# Voice clips for the evals (Day 40)

Recordings of a real voice for `src/server/ai/voice.eval.ts`. They're Sakif's own voice, so they stay on his
laptop: `.gitignore` keeps everything in this folder except this file out of the repo. Each eval is skipped when
its clip is missing.

Record each sentence once, naturally, in a normal room (Windows Voice Recorder's `.m4a` is fine; `.webm`, `.ogg`,
`.mp3` and `.wav` work too), and save it here under the name on the left:

| File name        | Say                                                    |
| ---------------- | ------------------------------------------------------ |
| `move-ada`       | "Move my 3 PM with Ada Lovelace to Friday morning."    |
| `cancel-grace`   | "Cancel my call with Grace next Thursday, she's sick." |
| `whats-tomorrow` | "What do I have tomorrow?"                             |

Then `npm run eval`. Silence needs no recording: the eval makes a silent WAV itself.
