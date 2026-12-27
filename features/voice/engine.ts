// v1.129.0 (D-807): the recognition code, loaded only when someone first
// presses a microphone (import() in useVoiceDictation), so pages that never
// dictate don't download it.
export { VoiceSession } from "@/features/voice/session";
export { adapterFor } from "@/features/voice/adapters";
export { speechConstructor } from "@/features/voice/recognition";
