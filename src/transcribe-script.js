"use strict";

// The engine script, written into the engine folder by the plugin so it always matches the plugin's version.
// It runs inside the engine's own Python virtual environment (see transcribe-setup.js), never inside Obsidian.
// Modes: --probe, --download (the only one that uses the network), --selftest, and the default: transcribe a file.
// Progress goes to stdout as one JSON object per line. It uses faster-whisper (CTranslate2) and decodes the audio to
// 16 kHz mono float32 with ffmpeg, as the author's manual pipeline does, falling back to PyAV (installed with faster-whisper).

/** Bump when the script text changes; the plugin rewrites the script file when the text on disk differs. */
const SCRIPT_VERSION = "1";

const TRANSCRIBE_PY = String.raw`
# Lorebook local transcription engine. Written by the Lorebook plugin: edits here are overwritten.
# Modes: --probe, --download, --selftest, and the default, transcribe an audio file.
# Progress goes to stdout as one JSON object per line ("ev" says what it is). Transcription itself never uses the network.
import argparse
import json
import os
import shutil
import subprocess
import sys
import threading
import time

SCRIPT_VERSION = "${SCRIPT_VERSION}"
REPOS = {
    "small": "Systran/faster-whisper-small",
    "medium": "Systran/faster-whisper-medium",
    "large-v3": "Systran/faster-whisper-large-v3",
}
SAMPLE_RATE = 16000


def emit(**kw):
    print(json.dumps(kw, ensure_ascii=True), flush=True)


def offline():
    # Only the install step may reach the network. Everything else must work without it.
    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["TRANSFORMERS_OFFLINE"] = "1"


def preload_gpu_libs():
    # The NVIDIA wheels (cublas, cudnn) put their libraries inside site-packages, where the loader does not look.
    try:
        import glob
        import site
        roots = list(site.getsitepackages())
        for root in roots:
            for sub in glob.glob(os.path.join(root, "nvidia", "*")):
                if os.name == "nt":
                    b = os.path.join(sub, "bin")
                    if os.path.isdir(b):
                        os.add_dll_directory(b)
                        os.environ["PATH"] = b + os.pathsep + os.environ.get("PATH", "")
                else:
                    import ctypes
                    for lib in sorted(glob.glob(os.path.join(sub, "lib", "*.so*"))):
                        try:
                            ctypes.CDLL(lib, mode=ctypes.RTLD_GLOBAL)
                        except OSError:
                            pass
    except Exception:
        pass


def cuda_count():
    try:
        import ctranslate2
        return int(ctranslate2.get_cuda_device_count())
    except Exception:
        return 0


def model_ready(path):
    try:
        return os.path.getsize(os.path.join(path, "model.bin")) > 50 * 1024 * 1024 and os.path.exists(os.path.join(path, "config.json"))
    except OSError:
        return False


def folder_bytes(path):
    total = 0
    for root, _dirs, files in os.walk(path):
        for f in files:
            try:
                total += os.path.getsize(os.path.join(root, f))
            except OSError:
                pass
    return total


def cmd_probe(a):
    offline()
    info = {"ev": "probe", "python": sys.version.split()[0], "script": SCRIPT_VERSION}
    try:
        import faster_whisper
        info["faster_whisper"] = getattr(faster_whisper, "__version__", "?")
    except Exception as e:
        info["faster_whisper_error"] = str(e)
    try:
        import ctranslate2
        info["ctranslate2"] = ctranslate2.__version__
    except Exception as e:
        info["ctranslate2_error"] = str(e)
    preload_gpu_libs()
    info["cuda_devices"] = cuda_count()
    emit(**info)
    return 0


def cmd_download(a):
    # The one step that talks to huggingface.co. Files land in --model-dir; an interrupted download resumes.
    os.environ["HF_HUB_DISABLE_PROGRESS_BARS"] = "1"
    os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
    from huggingface_hub import snapshot_download
    repo = REPOS[a.model]
    os.makedirs(a.model_dir, exist_ok=True)
    stop = threading.Event()

    def watch():
        while not stop.wait(2.0):
            emit(ev="download", bytes=folder_bytes(a.model_dir), expected=a.expected_bytes)

    t = threading.Thread(target=watch, daemon=True)
    t.start()
    try:
        snapshot_download(
            repo,
            local_dir=a.model_dir,
            allow_patterns=["config.json", "preprocessor_config.json", "model.bin", "tokenizer.json", "vocabulary.*"],
        )
    finally:
        stop.set()
    if not model_ready(a.model_dir):
        emit(ev="error", message="The download finished but the model files are incomplete.", kind="incomplete")
        return 3
    emit(ev="download", bytes=folder_bytes(a.model_dir), expected=a.expected_bytes)
    emit(ev="downloaded", model=a.model)
    return 0


def pick_device(a):
    want = a.device
    if want == "cpu":
        return "cpu", "int8"
    preload_gpu_libs()
    if cuda_count() > 0:
        return "cuda", "float16"
    if want == "cuda":
        emit(ev="device", message="No usable NVIDIA GPU was found, so the processor is used.")
    return "cpu", "int8"


def load_model(a):
    from faster_whisper import WhisperModel
    device, compute = pick_device(a)
    threads = max(1, int(a.threads or os.cpu_count() or 4))
    if not model_ready(a.model_dir):
        raise RuntimeError("The speech model is not installed in " + a.model_dir)
    try:
        m = WhisperModel(a.model_dir, device=device, compute_type=compute, cpu_threads=threads, local_files_only=True)
    except Exception as e:
        if device != "cuda":
            raise
        emit(ev="device", message="The GPU could not be used (" + str(e)[:160] + "), so the processor is used.")
        device, compute = "cpu", "int8"
        m = WhisperModel(a.model_dir, device=device, compute_type=compute, cpu_threads=threads, local_files_only=True)
    emit(ev="model", device=device, compute=compute, threads=threads)
    return m


def decode_audio(a):
    import numpy as np
    ffmpeg = a.ffmpeg or shutil.which("ffmpeg")
    if not ffmpeg:
        try:
            import imageio_ffmpeg
            ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()
        except Exception:
            ffmpeg = None
    if ffmpeg:
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
        r = subprocess.run(
            [ffmpeg, "-v", "error", "-nostdin", "-i", a.audio, "-f", "f32le", "-ac", "1", "-ar", str(SAMPLE_RATE), "-"],
            capture_output=True, creationflags=flags,
        )
        if r.returncode == 0 and len(r.stdout) >= 4:
            return np.frombuffer(r.stdout, dtype=np.float32), "ffmpeg"
        emit(ev="log", message="ffmpeg could not read the file (" + r.stderr.decode("utf-8", "replace").strip()[-200:] + "); trying the built-in decoder.")
    from faster_whisper import decode_audio as fw_decode
    return fw_decode(a.audio, sampling_rate=SAMPLE_RATE), "pyav"


def pid_alive(pid):
    if pid <= 0:
        return False
    if os.name == "nt":
        import ctypes
        k = ctypes.windll.kernel32
        h = k.OpenProcess(0x1000, False, pid)
        if not h:
            return False
        code = ctypes.c_ulong()
        ok = k.GetExitCodeProcess(h, ctypes.byref(code))
        k.CloseHandle(h)
        return bool(ok) and code.value == 259
    try:
        os.kill(pid, 0)
        return True
    except PermissionError:
        return True
    except OSError:
        return False


def cmd_transcribe(a):
    # One writer per output file: a process left over from an earlier session must not run beside this one.
    lock = a.out + ".lock"
    try:
        with open(lock, encoding="utf-8") as f:
            other = int(f.read().strip() or "0")
        if other and other != os.getpid() and pid_alive(other):
            emit(ev="error", kind="locked", message="This recording is already being transcribed by process " + str(other) + " from an earlier session. Wait for it to finish, or end that python process, then continue. If nothing is running, delete " + lock + ".")
            return 6
    except (OSError, ValueError):
        pass
    with open(lock, "w", encoding="utf-8") as f:
        f.write(str(os.getpid()))
    try:
        return run_transcribe(a)
    finally:
        try:
            os.remove(lock)
        except OSError:
            pass


def run_transcribe(a):
    offline()
    import numpy as np
    t0 = time.time()
    if not os.path.isfile(a.audio):
        emit(ev="error", message="The recording was not found: " + a.audio, kind="missing")
        return 4
    audio, how = decode_audio(a)
    total = float(len(audio)) / SAMPLE_RATE
    emit(ev="decoded", total=round(total, 1), decoder=how)
    prompt = None
    if a.prompt_file and os.path.isfile(a.prompt_file):
        with open(a.prompt_file, encoding="utf-8") as f:
            prompt = f.read().strip() or None
    model = load_model(a)
    offset = float(a.resume_from or 0)
    if offset > 0:
        audio = audio[int(offset * SAMPLE_RATE):]
    lang = None if a.language in (None, "", "auto") else a.language
    segs, info = model.transcribe(
        audio, language=lang, vad_filter=True, beam_size=5,
        condition_on_previous_text=False, initial_prompt=prompt,
    )
    emit(ev="language", language=info.language, probability=round(float(info.language_probability), 2))
    count = 0
    started = time.time()
    with open(a.out, "a", encoding="utf-8") as f:
        for s in segs:
            text = s.text.strip()
            if not text:
                continue
            start, end = round(s.start + offset, 1), round(s.end + offset, 1)
            f.write(json.dumps({"start": start, "end": end, "text": text}, ensure_ascii=False) + "\n")
            f.flush()
            count += 1
            emit(ev="seg", t=end, total=round(total, 1), text=text, wall=round(time.time() - started, 1))
    emit(ev="done", segments=count, total=round(total, 1), wall=round(time.time() - t0, 1))
    return 0


def cmd_selftest(a):
    offline()
    import numpy as np
    model = load_model(a)
    segs, _info = model.transcribe(np.zeros(SAMPLE_RATE, dtype=np.float32), language="en", vad_filter=False, beam_size=1)
    list(segs)
    emit(ev="selftest", ok=True, script=SCRIPT_VERSION)
    return 0


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--probe", action="store_true")
    p.add_argument("--download", action="store_true")
    p.add_argument("--selftest", action="store_true")
    p.add_argument("--audio")
    p.add_argument("--out")
    p.add_argument("--model", default="medium", choices=sorted(REPOS))
    p.add_argument("--model-dir")
    p.add_argument("--language", default="ru")
    p.add_argument("--device", default="auto", choices=["auto", "cpu", "cuda"])
    p.add_argument("--threads", type=int, default=0)
    p.add_argument("--ffmpeg")
    p.add_argument("--prompt-file")
    p.add_argument("--resume-from", type=float, default=0.0)
    p.add_argument("--expected-bytes", type=int, default=0)
    a = p.parse_args()
    try:
        if a.probe:
            return cmd_probe(a)
        if a.download:
            return cmd_download(a)
        if a.selftest:
            return cmd_selftest(a)
        return cmd_transcribe(a)
    except SystemExit:
        raise
    except BaseException as e:
        import traceback
        traceback.print_exc(file=sys.stderr)
        emit(ev="error", message=str(e)[:400], kind=type(e).__name__)
        return 2


if __name__ == "__main__":
    sys.exit(main())
`.replace(/^\n/, "");

module.exports = { SCRIPT_VERSION, TRANSCRIBE_PY };
