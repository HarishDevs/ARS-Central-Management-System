import { beforeEach, describe, expect, it, vi } from "vitest";
import { VoiceSession, type VoiceSessionState } from "@/features/voice/session";
import type { RecognitionConstructor, RecognitionLike } from "@/features/voice/recognition";
import type { VoiceAdapter } from "@/features/voice/adapters";

// v1.129.0 (D-807): the session state machine with a fake recognition and a
// fake field: notice, on-device first, strict mode, errors, pause, language.
class FakeRecognition implements RecognitionLike {
  static instances: FakeRecognition[] = [];
  static availability = "unavailable";
  static installResult = true;
  static available = vi.fn(async () => FakeRecognition.availability);
  static install = vi.fn(async () => {
    if (FakeRecognition.installResult) FakeRecognition.availability = "available";
    return FakeRecognition.installResult;
  });
  lang = "";
  continuous = false;
  interimResults = false;
  maxAlternatives = 1;
  // Like the browser's: an accessor on the prototype (what feature detection looks for).
  private local = false;
  get processLocally() {
    return this.local;
  }
  set processLocally(value: boolean) {
    this.local = value;
  }
  started = false;
  onstart: (() => void) | null = null;
  onaudiostart: (() => void) | null = null;
  onresult: RecognitionLike["onresult"] = null;
  onerror: RecognitionLike["onerror"] = null;
  onend: (() => void) | null = null;
  constructor() {
    FakeRecognition.instances.push(this);
  }
  start() {
    this.started = true;
  }
  stop() {
    this.onend?.();
  }
  abort() {
    this.onend?.();
  }
  emit(...results: [string, boolean][]) {
    this.onresult?.({ resultIndex: 0, results: Object.assign(results.map(([transcript, isFinal]) => Object.assign([{ transcript }], { isFinal })), { length: results.length }) });
  }
}
const Ctor = FakeRecognition as unknown as RecognitionConstructor;
const last = () => FakeRecognition.instances[FakeRecognition.instances.length - 1]!;

function field(alive = true) {
  const inserted: string[] = [];
  const adapter: VoiceAdapter & { inserted: string[]; isAlive: boolean } = {
    kind: "input",
    element: {} as HTMLElement,
    inserted,
    isAlive: alive,
    insert(text) {
      inserted.push(text);
      return { inserted: text, truncated: false };
    },
    alive() {
      return this.isAlive;
    },
    release: vi.fn(),
  };
  return adapter;
}

function session(options: Partial<ConstructorParameters<typeof VoiceSession>[0]> = {}) {
  const states: VoiceSessionState[] = [];
  const adapter = (options.adapter as ReturnType<typeof field>) ?? field();
  let now = 1000;
  const voice = new VoiceSession({ ctor: Ctor, adapter, lang: "en-IN", privacy: "AUTO", noticeSeen: true, onChange: (state) => states.push(state), now: () => now, ...options });
  return { voice, adapter, states, tick: (ms: number) => (now += ms) };
}

beforeEach(() => {
  FakeRecognition.instances = [];
  FakeRecognition.availability = "unavailable";
  FakeRecognition.installResult = true;
});

describe("VoiceSession", () => {
  it("unsupported browser", async () => {
    const { voice } = session({ ctor: null });
    await voice.begin();
    expect(voice.snapshot.phase).toBe("unsupported");
  });
  it("no language: asks for one", async () => {
    const { voice } = session({ lang: null });
    await voice.begin();
    expect(voice.snapshot.phase).toBe("language");
    voice.setLanguage("ta-IN");
    await Promise.resolve();
    await Promise.resolve();
    expect(last().lang).toBe("ta-IN");
  });
  it("first use with the browser service shows the notice, then listens", async () => {
    const accepted = vi.fn();
    const { voice } = session({ noticeSeen: false, onNoticeAccepted: accepted });
    await voice.begin();
    expect(voice.snapshot.phase).toBe("notice");
    expect(FakeRecognition.instances).toHaveLength(0);
    voice.acceptNotice();
    expect(accepted).toHaveBeenCalledOnce();
    expect(voice.snapshot.phase).toBe("requesting");
    expect(last().processLocally).toBe(false);
    last().onstart?.();
    expect(voice.snapshot.phase).toBe("listening");
  });
  it("on-device first: listens locally without the notice", async () => {
    FakeRecognition.availability = "available";
    const { voice } = session({ noticeSeen: false });
    await voice.begin();
    expect(voice.snapshot.phase).toBe("requesting");
    expect(voice.snapshot.local).toBe(true);
    expect(last().processLocally).toBe(true);
  });
  it("On-device only never falls back: unavailable", async () => {
    const { voice } = session({ privacy: "ON_DEVICE_ONLY" });
    await voice.begin();
    expect(voice.snapshot.phase).toBe("unavailable");
    expect(FakeRecognition.instances).toHaveLength(0);
  });
  it("On-device only offers the download, then listens locally", async () => {
    FakeRecognition.availability = "downloadable";
    const { voice } = session({ privacy: "ON_DEVICE_ONLY" });
    await voice.begin();
    expect(voice.snapshot.phase).toBe("download");
    await voice.download();
    expect(FakeRecognition.install).toHaveBeenCalled();
    expect(voice.snapshot.phase).toBe("requesting");
    expect(last().processLocally).toBe(true);
  });
  it("On-device only: a failed download stays unavailable (never the online service)", async () => {
    FakeRecognition.availability = "downloadable";
    FakeRecognition.installResult = false;
    const { voice } = session({ privacy: "ON_DEVICE_ONLY" });
    await voice.begin();
    await voice.download();
    expect(voice.snapshot.phase).toBe("unavailable");
    expect(FakeRecognition.instances).toHaveLength(0);
  });
  it("inserts only finals, once; interim is kept for the panel", async () => {
    const { voice, adapter } = session();
    await voice.begin();
    last().onstart?.();
    last().emit(["hello", false]);
    expect(voice.snapshot.interim).toBe("hello");
    expect(adapter.inserted).toEqual([]);
    last().emit(["hello world", true]);
    last().emit(["hello world", true]);
    expect(adapter.inserted).toEqual(["hello world"]);
    expect(voice.snapshot.interim).toBe("");
  });
  it("stop: finishing, then stopped", async () => {
    const { voice } = session();
    await voice.begin();
    last().onstart?.();
    last().emit(["done", true]);
    voice.stop();
    expect(voice.snapshot.phase).toBe("stopped");
    expect(voice.snapshot.insertedCount).toBe(1);
  });
  it("ending with nothing heard is 'no speech'", async () => {
    const { voice } = session();
    await voice.begin();
    last().onstart?.();
    last().onend?.();
    expect(voice.snapshot.phase).toBe("no-speech");
  });
  it.each([
    ["not-allowed", "denied"],
    ["no-speech", "no-speech"],
    ["audio-capture", "no-microphone"],
    ["network", "network"],
    ["language-not-supported", "language"],
    ["bad-grammar", "error"],
  ])("browser error %s → %s", async (error, phase) => {
    const { voice } = session();
    await voice.begin();
    last().onerror?.({ error });
    last().onend?.();
    expect(voice.snapshot.phase).toBe(phase);
  });
  it("an aborted error is not a failure", async () => {
    const { voice } = session();
    await voice.begin();
    last().onstart?.();
    last().onerror?.({ error: "aborted" });
    expect(voice.snapshot.phase).toBe("listening");
  });
  it("pause and resume keep counting time and start a new recognition", async () => {
    const { voice, tick } = session();
    await voice.begin();
    last().onstart?.();
    tick(5000);
    voice.pause();
    expect(voice.snapshot.phase).toBe("paused");
    expect(voice.elapsed()).toBe(5000);
    tick(60_000);
    expect(voice.elapsed()).toBe(5000);
    voice.resume();
    expect(FakeRecognition.instances).toHaveLength(2);
    last().onstart?.();
    tick(2000);
    expect(voice.elapsed()).toBe(7000);
  });
  it("a language change while listening restarts in the new language", async () => {
    const { voice } = session();
    await voice.begin();
    last().onstart?.();
    voice.setLanguage("hi-IN");
    await Promise.resolve();
    await Promise.resolve();
    expect(FakeRecognition.instances).toHaveLength(2);
    expect(last().lang).toBe("hi-IN");
  });
  it("close (unmount, route change, hidden tab) aborts and ignores late results", async () => {
    const { voice, adapter } = session();
    await voice.begin();
    const first = last();
    first.onstart?.();
    voice.close();
    expect(voice.snapshot.phase).toBe("stopped");
    first.emit(["late words", true]);
    expect(adapter.inserted).toEqual([]);
  });
  it("a field that closed stops the session", async () => {
    const adapter = field();
    const { voice } = session({ adapter });
    await voice.begin();
    last().onstart?.();
    adapter.isAlive = false;
    last().emit(["lost", true]);
    expect(voice.snapshot.phase).toBe("field-gone");
    expect(adapter.inserted).toEqual([]);
  });
  it("destroy releases the field's anchor", async () => {
    const { voice, adapter } = session();
    await voice.begin();
    voice.destroy();
    expect(adapter.release).toHaveBeenCalled();
  });
});
