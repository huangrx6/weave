"""Single-thread file debugger for local CPython. No package installation required."""
import dis
import functools
import json
import math
import re
import os
import queue
import runpy
import sys
import threading
import types

# Reserve the command channel before running user code. Keep target print()
# output and tracebacks on stderr, separate from protocol events on stdout.
events = os.fdopen(os.dup(1), "w", encoding="utf-8")
os.dup2(2, 1)
commands = os.dup(0)
with open(os.devnull, "rb") as empty:
    os.dup2(empty.fileno(), 0)

root, entry = sys.argv[1:3]
sys.argv = sys.argv[2:]
sys.path[0] = os.path.dirname(entry)
inbox = queue.Queue()


def read_commands():
    with os.fdopen(commands, "r", encoding="utf-8") as stream:
        for line in stream:
            inbox.put(line.rstrip("\n"))
    inbox.put("close")


def send(**event):
    print(json.dumps(event), file=events, flush=True)


def preview(value):
    # Avoid user-defined __repr__, properties and other executable accessors.
    kind = type(value)
    if kind is str:
        return repr(value[:320])
    if kind is int and value.bit_length() > 1024:
        return "<int>"
    if kind is int or kind is float or kind is bool or kind is type(None):
        return repr(value)
    return "<" + type.__dict__["__name__"].__get__(kind) + ">"


@functools.lru_cache(maxsize=512)
def relative(file):
    if file.startswith("<"):
        return ""
    try:
        rel = os.path.relpath(os.path.realpath(file), root).replace(os.sep, "/")
    except ValueError:
        return ""
    if rel.startswith("../") or set(rel.split("/")) & {".venv", "venv", "site-packages"}:
        return ""
    return rel


def update_lines(code, name):
    lines = executable.setdefault(name, set())
    for _, line in dis.findlinestarts(code):
        if line and line > 0:
            lines.add(line)
    for const in code.co_consts:
        if isinstance(const, types.CodeType):
            update_lines(const, name)


def verify():
    send(verified=[{"path": name, "line": line} for name, line in breaks
                   if line in executable.get(name, ())])



sensitive = re.compile(r"password|passwd|secret|token|cookie|auth|api.?key|private.?key|credential|headers?|^env$", re.I)


def copy_value(value, depth, budget):
    # Exact builtins only. Never iterate, stringify or inspect user objects.
    budget[0] -= 1
    if depth > 3 or budget[0] < 0:
        raise ValueError
    kind = type(value)
    if value is None or kind is bool:
        return value
    if kind is int and abs(value) <= 9007199254740991:
        return value
    if kind is float and math.isfinite(value):
        return value
    if kind is str and len(value) <= 1024:
        budget[1] -= len(value)
        if budget[1] >= 0:
            return value
    if kind is list and len(value) <= 32:
        return [copy_value(item, depth + 1, budget) for item in value]
    if kind is dict and len(value) <= 32:
        result = {}
        for key, item in value.items():
            if type(key) is not str or len(key) > 80 or sensitive.search(key) or key in ("__proto__", "constructor", "prototype"):
                raise ValueError
            result[key] = copy_value(item, depth + 1, budget)
        return result
    raise ValueError


def capture(frame):
    code = frame.f_code
    count = code.co_argcount + code.co_kwonlyargcount
    if code.co_name.startswith("<") or count > 16 or code.co_flags & (0x04 | 0x08):
        return None
    names = code.co_varnames[:count]
    budget = [96, 8192]
    current = frame.f_locals

    def field(name):
        item = dict(name=name, type="unknown")
        if sensitive.search(name):
            item["missing"] = "敏感参数"
        elif name not in current:
            item["missing"] = "参数当前不可用"
        else:
            try:
                value = copy_value(current[name], 0, budget)
                item.update(type=type(value).__name__, value=value)
            except (ValueError, RuntimeError):
                item["missing"] = "无法完整读取"
        return item

    params = [field(name) for name in names]
    others = [field(name) for name in code.co_varnames[count:count+32] if name in current]
    return dict(method=code.co_name, params=params, locals=others)


def inspect(frame, index):
    frames, stack = [], []
    while frame is not None and len(stack) < 40:
        name = relative(frame.f_code.co_filename)
        if name:
            frames.append(frame)
            stack.append(dict(name=frame.f_code.co_name, path=name, line=frame.f_lineno))
        frame = frame.f_back
    if index >= len(frames):
        return
    variables = []
    for name, value in frames[index].f_locals.items():
        if type(name) is str and not name.startswith("__"):
            variables.append(dict(name=name[:100], value=preview(value)))
            if len(variables) >= 80:
                break
    send(paused=True, stack=stack, variables=variables, frameIndex=index, capture=capture(frames[index]))


def trace(frame, event, _):
    global mode, selected, breaks
    name = relative(frame.f_code.co_filename)
    if not name:
        return None
    if event == "call" and name not in executable:
        update_lines(frame.f_code, name)
        if any(file == name for file, _ in breaks):
            verify()
    if event == "return" and frame is selected:
        mode, selected = "step", None
    if event != "line":
        return trace
    stop = mode == "step" or (mode == "next" and frame is selected) or (name, frame.f_lineno) in breaks
    if stop:
        inspect(frame, 0)
    while stop or not inbox.empty():
        command = inbox.get()
        if command == "close":
            raise SystemExit()
        if command.startswith("["):
            breaks = {(p["path"], p["line"]) for p in json.loads(command)}
            verify()
        elif command.startswith("frame ") and stop:
            inspect(frame, int(command.split()[1]))
        elif command == "pause" and not stop:
            stop = True
            inspect(frame, 0)
        elif stop and command in {"resume", "step", "next", "out"}:
            mode = command
            selected = frame if command in {"next", "out"} else None
            send(paused=False)
            break
    return trace


threading.Thread(target=read_commands, daemon=True).start()
first = inbox.get()
if first == "close":
    raise SystemExit()
breaks = {(p["path"], p["line"]) for p in json.loads(first)}
executable = {}
mode, selected = ("resume" if breaks else "step"), None
sys.settrace(trace)
try:
    runpy.run_path(entry, run_name="__main__")
finally:
    sys.settrace(None)
