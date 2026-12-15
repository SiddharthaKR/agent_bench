"""Runtime guard for model-written bench code. Imported before the bench, inside the simulator's Python.

An audit hook denies file access outside the workspace, process creation, sockets and native loading. It is a
second line behind the static guard, not an operating-system sandbox: see the A3.1 notes on its limits.
"""
import os
import sys

_ws = os.path.normcase(os.path.realpath(os.getcwd()))


def _norm(p):
    return os.path.normcase(os.path.realpath(p))


_read_roots = [_ws]
for _p in list(sys.path) + [sys.prefix, sys.base_prefix, sys.exec_prefix]:
    if _p and os.path.isdir(_p) and _norm(_p) != _ws:
        _read_roots.append(_norm(_p))
_read_roots = tuple(sorted(set(_read_roots)))

_DENY_EVENTS = (
    "subprocess.Popen", "os.system", "os.exec", "os.spawn", "os.posix_spawn", "os.fork", "os.forkpty", "os.startfile",
    "socket.", "ctypes.dlopen", "ctypes.call_function", "ctypes.cdata", "ctypes.addressof", "ctypes.set_exception",
    "os.putenv", "os.unsetenv", "os.kill", "os.add_dll_directory", "winreg.", "msvcrt.", "webbrowser.open",
    "urllib.Request", "http.client.", "ftplib.", "smtplib.", "telnetlib.", "pty.", "mmap.", "shutil.rmtree_",
)
_DENY_IMPORTS = {"subprocess", "socket", "ctypes", "multiprocessing", "winreg", "msvcrt", "_winapi", "urllib", "http", "ftplib", "smtplib", "telnetlib", "webbrowser", "pty", "mmap"}


def _under(path, roots):
    n = _norm(path)
    return any(n == r or n.startswith(r + os.sep) for r in roots)


def _path(arg):
    if isinstance(arg, int):
        return None
    if isinstance(arg, bytes):
        arg = os.fsdecode(arg)
    return os.fspath(arg)


def _hook(event, args):
    if event == "open":
        p = _path(args[0])
        if p is None:
            return
        mode = args[1] if len(args) > 1 and isinstance(args[1], str) else "r"
        write = any(c in mode for c in "wax+")
        if not _under(p, (_ws,) if write else _read_roots):
            raise PermissionError("bench_guard: %s of %s is outside the bench workspace" % ("write" if write else "read", p))
        return
    if event in ("os.listdir", "os.scandir", "os.chdir", "os.mkdir", "os.remove", "os.rename", "os.rmdir", "os.chmod", "os.truncate", "os.symlink", "os.link", "shutil.copyfile", "shutil.copytree", "shutil.move"):
        for a in args:
            p = _path(a) if isinstance(a, (str, bytes, os.PathLike)) else None
            if p is not None and not _under(p, (_ws,) if event != "os.listdir" and event != "os.scandir" else _read_roots):
                raise PermissionError("bench_guard: %s on %s is outside the bench workspace" % (event, p))
        return
    if event == "import":
        top = str(args[0]).split(".")[0]
        if top in _DENY_IMPORTS:
            raise ImportError("bench_guard: import of %s is not allowed in a public bench" % top)
        return
    for d in _DENY_EVENTS:
        if event.startswith(d):
            raise PermissionError("bench_guard: %s is not allowed in a public bench" % event)


sys.addaudithook(_hook)
