"""Piper text-to-speech worker for CodeWorks (Read aloud).

Started by server/src/services/speech.ts with the Piper venv's python. Loads the voice once, then answers one JSON
request per stdin line: {"id": n, "text": "..."} -> {"id": n, "wav": "<base64 WAV>"} or {"id": n, "error": "..."}.
Exits when stdin closes, so it never outlives the CodeWorks process that started it.
"""
import base64
import io
import json
import sys
import wave

from piper import PiperVoice


def main() -> None:
    voice = PiperVoice.load(sys.argv[1])
    print(json.dumps({"ready": True}), flush=True)
    for line in sys.stdin:
        req = None
        try:
            req = json.loads(line)
            buf = io.BytesIO()
            with wave.open(buf, "wb") as w:
                voice.synthesize_wav(str(req["text"]), w)
            out = {"id": req["id"], "wav": base64.b64encode(buf.getvalue()).decode("ascii")}
        except Exception as e:  # one bad request must not end the worker
            out = {"id": req.get("id") if isinstance(req, dict) else None, "error": str(e)[:300]}
        print(json.dumps(out), flush=True)


if __name__ == "__main__":
    main()
