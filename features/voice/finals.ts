// v1.129.0 (D-804): which recognition results to insert. Only final results
// are inserted, each once; interim results are shown in the status panel and
// never inserted (owner's spec "Insertion"). Unit-tested in
// tests/voice/finals.test.ts.
//
// Guards against the browsers' known repeats:
// - a result index already inserted is never inserted again (an event repeats
//   earlier results, and `resultIndex` can point before them);
// - Chrome on Android in continuous mode sends each new final as the whole
//   text so far ("hello", then "hello world"): only the new words go in;
// - the same final text twice in a row within a moment (a duplicate event) is dropped.
export interface ResultLike {
  isFinal: boolean;
  transcript: string;
}

export interface TakeResult {
  finals: string[];
  interim: string;
}

const REPEAT_MS = 1_500;

export class FinalTracker {
  private readonly committed = new Set<number>();
  private lastFinal = "";
  private lastIndex = -1;
  private lastAt = Number.NEGATIVE_INFINITY;

  // A new recognition (resume, language change) numbers its results from 0 again.
  restart(): void {
    this.committed.clear();
    this.lastIndex = -1;
  }

  take(resultIndex: number, results: readonly ResultLike[], now: number): TakeResult {
    const finals: string[] = [];
    const interim: string[] = [];
    for (let index = Math.max(0, resultIndex); index < results.length; index += 1) {
      const result = results[index];
      if (!result) continue;
      const text = result.transcript.trim();
      if (!result.isFinal) {
        if (text) interim.push(text);
        continue;
      }
      if (this.committed.has(index)) continue;
      this.committed.add(index);
      if (!text) continue;
      let fresh = text;
      if (this.lastFinal && text === this.lastFinal && now - this.lastAt < REPEAT_MS) fresh = "";
      else if (this.lastFinal && index === this.lastIndex + 1 && text.length > this.lastFinal.length && text.startsWith(this.lastFinal) && /^\s/.test(text.slice(this.lastFinal.length))) {
        fresh = text.slice(this.lastFinal.length).trim();
      }
      this.lastFinal = text;
      this.lastIndex = index;
      this.lastAt = now;
      if (fresh) finals.push(fresh);
    }
    return { finals, interim: interim.join(" ") };
  }
}
