"""Interpret a small pure subset of a Python file. No project code is loaded."""
import ast
import json
import math
import operator
import re
import sys

MAX_STEPS = 64
SENSITIVE = re.compile(r"password|passwd|secret|token|cookie|auth|api.?key|private.?key|credential|headers?|^env$", re.I)
BUILTINS = {"len": len, "min": min, "max": max, "sum": sum, "abs": abs, "round": round,
            "int": int, "float": float, "str": str, "bool": bool, "any": any, "all": all}
UNARY = {ast.Not: operator.not_, ast.UAdd: operator.pos, ast.USub: operator.neg}
BINARY = {ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul, ast.Div: operator.truediv,
          ast.FloorDiv: operator.floordiv, ast.Mod: operator.mod, ast.Pow: operator.pow}
COMPARE = {ast.Eq: operator.eq, ast.NotEq: operator.ne, ast.Lt: operator.lt, ast.LtE: operator.le,
           ast.Gt: operator.gt, ast.GtE: operator.ge, ast.In: lambda a, b: a in b,
           ast.NotIn: lambda a, b: a not in b, ast.Is: operator.is_, ast.IsNot: operator.is_not}
STR_METHODS = {"upper": str.upper, "lower": str.lower, "strip": str.strip,
               "startswith": str.startswith, "endswith": str.endswith}


class Unsupported(Exception):
    pass


def bounded(value, depth=0):
    """Count repeated references too, before rendering nested collections."""
    if depth > 8:
        raise Unsupported("数据嵌套超过 8 层")
    weight = 1
    if isinstance(value, (list, tuple, dict)):
        if len(value) > 256:
            raise Unsupported("集合超过 256 项")
        for item in value.items() if isinstance(value, dict) else value:
            weight += bounded(item, depth + 1)
            if weight > 4096:
                raise Unsupported("试算数据过大")
    elif isinstance(value, str):
        if len(value) > 4096:
            raise Unsupported("字符串超过 4096 个字符")
        weight += len(value)
    elif isinstance(value, int):
        if value.bit_length() > 512:
            raise Unsupported("整数过大")
    elif isinstance(value, float):
        if not math.isfinite(value):
            raise Unsupported("结果非有限数字")
    elif value is not None:
        raise Unsupported("不支持此数据类型")
    return weight


def binary(op, a, b):
    if type(op) not in BINARY or (isinstance(op, ast.Mod) and isinstance(a, str)):
        raise Unsupported("不支持此运算")
    if isinstance(op, ast.Pow) and (type(b) is not int or abs(b) > 32):
        raise Unsupported("指数需为 −32 到 32 的整数")
    if isinstance(op, ast.Mult):
        for seq, count in ((a, b), (b, a)):
            if isinstance(seq, (list, tuple, str)) and isinstance(count, int):
                if len(seq) * count > (4096 if isinstance(seq, str) else 256):
                    raise Unsupported("重复次数过大")
    return BINARY[type(op)](a, b)


def subscript(node):
    # Python 3.8 wraps plain indices in ast.Index.
    return node.slice.value if type(node.slice).__name__ == "Index" else node.slice


def clean(value):
    if isinstance(value, dict):
        return {k: "[已隐藏]" if SENSITIVE.search(str(k)) else clean(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return type(value)(clean(v) for v in value)
    return value


def preview(value):
    text = repr(clean(value))
    return text if len(text) <= 160 else text[:159] + "…"


def parameters(fn):
    positional = fn.args.posonlyargs + fn.args.args
    return positional + fn.args.kwonlyargs


def describe(fn):
    params = []
    args = parameters(fn)
    defaults = fn.args.defaults + fn.args.kw_defaults
    defaults = [None] * (len(args) - len(defaults)) + defaults
    nodes = list(ast.walk(fn))
    for arg, default in zip(args, defaults):
        annotation = arg.annotation
        if isinstance(annotation, ast.Subscript):
            annotation = annotation.value
        tag = getattr(annotation, "id", getattr(annotation, "value", ""))
        initial = {"int": 0, "float": 0, "str": "", "bool": False, "list": [],
                   "tuple": [], "dict": {}, "List": [], "Dict": {}}.get(tag, 0) if isinstance(tag, str) else 0
        if not annotation or isinstance(initial, dict):
            fields = {}
            for node in nodes:
                if isinstance(node, ast.Subscript) and isinstance(node.value, ast.Name) and node.value.id == arg.arg:
                    key = subscript(node)
                    if isinstance(key, ast.Constant) and isinstance(key.value, str):
                        fields[key.value] = 0
                    elif isinstance(key, ast.Constant) and type(key.value) is int:
                        initial = []
                if isinstance(node, ast.Attribute) and isinstance(node.value, ast.Name) and node.value.id == arg.arg:
                    if node.attr in STR_METHODS:
                        initial = ""
                    if node.attr == "get":
                        initial = {}
                if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == "get":
                    owner = node.func.value
                    if isinstance(owner, ast.Name) and owner.id == arg.arg and node.args:
                        key = node.args[0]
                        if isinstance(key, ast.Constant) and isinstance(key.value, str):
                            fields[key.value] = 0
            if fields:
                initial = fields
        if isinstance(default, ast.Constant) and type(default.value) in (int, float, bool, str):
            initial = default.value
        elif isinstance(default, ast.UnaryOp) and isinstance(default.op, ast.USub) and isinstance(default.operand, ast.Constant):
            if type(default.operand.value) in (int, float):
                initial = -default.operand.value
        elif isinstance(default, (ast.List, ast.Tuple)):
            initial = []
        elif isinstance(default, ast.Dict) and not isinstance(initial, dict):
            initial = {}
        bounded(initial)
        if SENSITIVE.search(arg.arg):
            initial = ""
        kind = {bool: "boolean", str: "string", int: "number", float: "number"}.get(type(initial), "json")
        params.append(dict(name=arg.arg, kind=kind, initial=initial))
    return dict(name=fn.name, line=fn.lineno, endLine=fn.end_lineno, params=params)


class Trial:
    def __init__(self, source, variables, shadowed):
        self.source = source
        self.variables = variables
        self.shadowed = shadowed
        self.steps = []
        self.remaining = 2048

    def record(self, node, kind, label, value):
        if len(self.variables) > 32 or any(len(k) > 80 for k in self.variables):
            raise Unsupported("局部变量过多或名称过长")
        if len(self.steps) >= MAX_STEPS:
            raise Unsupported("试算超过 64 个步骤")
        locals_ = {k: "[已隐藏]" if SENSITIVE.search(k) else preview(v) for k, v in self.variables.items()}
        self.steps.append(dict(line=node.lineno, kind=kind, label=label[:100], value=value, locals=locals_))

    def branch(self, test):
        passed = bool(self.expr(test))
        label = ast.get_source_segment(self.source, test) or "条件"
        self.record(test, "branch", "条件" if SENSITIVE.search(label) else label, str(passed))
        return passed

    def expr(self, node):
        self.remaining -= 1
        if self.remaining < 0:
            raise Unsupported("表达式过于复杂")
        value = self.compute(node)
        bounded(value)
        return value

    def compute(self, n):
        if isinstance(n, ast.Name):
            if SENSITIVE.search(n.id):
                raise Unsupported("试算不读取敏感变量")
            if n.id not in self.variables:
                raise Unsupported("无法读取外部或未赋值的变量 " + n.id)
            return self.variables[n.id]
        if isinstance(n, ast.Constant):
            return n.value
        if isinstance(n, (ast.List, ast.Tuple)):
            items = [self.expr(item) for item in n.elts]
            return tuple(items) if isinstance(n, ast.Tuple) else items
        if isinstance(n, ast.Dict) and None not in n.keys:
            return {self.expr(k): self.expr(v) for k, v in zip(n.keys, n.values)}
        if isinstance(n, ast.Subscript):
            target, key = self.expr(n.value), self.expr(subscript(n))
            if isinstance(target, dict) and SENSITIVE.search(str(key)):
                raise Unsupported("试算不读取敏感字段")
            return target[key]
        if isinstance(n, ast.UnaryOp) and type(n.op) in UNARY:
            return UNARY[type(n.op)](self.expr(n.operand))
        if isinstance(n, ast.BinOp):
            return binary(n.op, self.expr(n.left), self.expr(n.right))
        if isinstance(n, ast.BoolOp):
            for operand in n.values:
                value = self.expr(operand)
                if bool(value) != isinstance(n.op, ast.And):
                    break
            return value
        if isinstance(n, ast.Compare):
            left = self.expr(n.left)
            for op, rhs in zip(n.ops, n.comparators):
                right = self.expr(rhs)
                if isinstance(op, (ast.Is, ast.IsNot)) and left is not None and right is not None:
                    raise Unsupported("仅支持与 None 的身份比较")
                if not COMPARE[type(op)](left, right):
                    return False
                left = right
            return True
        if isinstance(n, ast.IfExp):
            return self.expr(n.body if self.branch(n.test) else n.orelse)
        if isinstance(n, ast.Call) and not n.keywords:
            fn = n.func
            if isinstance(fn, ast.Name) and fn.id in BUILTINS and fn.id not in self.shadowed:
                args = [self.expr(arg) for arg in n.args]
                # Integer rounding may construct 10 ** -ndigits internally.
                if fn.id == "round" and len(args) == 2 and isinstance(args[1], int) and abs(args[1]) > 128:
                    raise Unsupported("舍入精度过大")
                if fn.id == "str":
                    args = clean(args)
                return BUILTINS[fn.id](*args)
            if isinstance(fn, ast.Attribute):
                target = self.expr(fn.value)
                if isinstance(target, dict) and fn.attr == "get":
                    args = [self.expr(arg) for arg in n.args]
                    if args and SENSITIVE.search(str(args[0])):
                        raise Unsupported("试算不读取敏感字段")
                    return target.get(*args)
                if isinstance(target, str) and fn.attr in STR_METHODS:
                    return STR_METHODS[fn.attr](target, *(self.expr(arg) for arg in n.args))
        raise Unsupported("不支持的表达式或调用 " + type(n).__name__)

    def block(self, statements):
        for n in statements:
            self.line = n.lineno
            if isinstance(n, ast.Pass) or (isinstance(n, ast.Expr) and isinstance(n.value, ast.Constant)
                                           and isinstance(n.value.value, str)):
                continue
            if isinstance(n, ast.If):
                result = self.block(n.body if self.branch(n.test) else n.orelse)
                if result is not None:
                    return result
            elif isinstance(n, (ast.Assign, ast.AnnAssign, ast.AugAssign)):
                targets = n.targets if isinstance(n, ast.Assign) else [n.target]
                if len(targets) != 1 or not isinstance(targets[0], ast.Name):
                    raise Unsupported("只支持给局部变量赋值")
                if n.value is None:
                    continue
                name = targets[0].id
                value = self.expr(n.value)
                if isinstance(n, ast.AugAssign):
                    value = binary(n.op, self.expr(n.target), value)
                    bounded(value)
                self.variables[name] = value
                self.record(n, "assign", name, "[已隐藏]" if SENSITIVE.search(name) else preview(value))
            elif isinstance(n, ast.Return):
                value = preview(self.expr(n.value) if n.value else None)
                self.record(n, "return", "返回", value)
                return {"value": value}
            elif isinstance(n, ast.Raise) and isinstance(n.exc, ast.Call) and isinstance(n.exc.func, ast.Name):
                call = n.exc
                name = call.func.id
                if not name.endswith(("Error", "Exception")) or call.keywords or n.cause:
                    raise Unsupported("仅支持简单异常")
                message = ", ".join(str(clean(self.expr(v))) for v in call.args)
                value = (name + (": " + message if message else ""))[:160]
                self.record(n, "throw", "抛出异常", value)
                return {"value": value, "thrown": True}
            else:
                raise Unsupported("不支持的语句 " + type(n).__name__)
        return None


def trial(item):
    source = item["source"].lstrip("\ufeff")
    if len(source) > 256 * 1024:
        raise Unsupported("源文件超过试算上限")
    tree = ast.parse(source)
    functions = [n for n in tree.body if isinstance(n, ast.FunctionDef) and not n.decorator_list
                 and not n.args.vararg and not n.args.kwarg and len(parameters(n)) <= 16]
    if "name" not in item:
        return {"functions": [describe(fn) for fn in functions[:64]]}

    matches = [fn for fn in functions if fn.name == item["name"]]
    if len(matches) != 1:
        raise Unsupported("请选择唯一的顶层函数，暂不支持装饰器或可变参数")
    fn = matches[0]
    args = item.get("args", [])
    params = parameters(fn)
    if not isinstance(args, list) or len(args) != len(params):
        raise Unsupported("参数数量与函数签名不一致")
    bounded(args)
    variables = {p.arg: value for p, value in zip(params, args)}
    # Never replace a project definition or local variable with a built-in.
    shadowed = set(variables)
    for node in tree.body + list(ast.walk(fn)):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            shadowed.add(node.name)
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            shadowed.update(a.asname or a.name.split(".")[0] for a in node.names)
        if isinstance(node, (ast.Assign, ast.AnnAssign, ast.AugAssign)):
            shadowed.update(v.id for v in ast.walk(node) if isinstance(v, ast.Name) and isinstance(v.ctx, ast.Store))

    runner = Trial(source, variables, shadowed)
    runner.record(fn, "call", fn.name, "")
    try:
        result = runner.block(fn.body)
        if result is None:
            runner.record(fn.body[-1], "return", "返回", "None")
            result = {"value": "None"}
        return dict(steps=runner.steps, **result)
    except Unsupported as exc:
        return {"error": f"第 {runner.line} 行：{exc}"}
    except (ArithmeticError, ValueError, TypeError, LookupError) as exc:
        return {"error": f"第 {runner.line} 行：{type(exc).__name__}，请检查参数值和类型"}


def respond(item):
    try:
        return trial(item)
    except Unsupported as exc:
        return {"error": str(exc)}
    except SyntaxError as exc:
        return {"error": f"第 {exc.lineno} 行存在 Python 语法错误"}
    except (RecursionError, OverflowError):
        return {"error": "表达式过于复杂"}
    except (TypeError, AttributeError, ValueError, KeyError):
        return {"error": "无法解析试算输入"}


if __name__ == "__main__":
    try:
        requests = json.loads(sys.stdin.buffer.read(4 * 1024 * 1024))
        if not isinstance(requests, list) or not 1 <= len(requests) <= 2:
            raise ValueError
        print(json.dumps([respond(item) for item in requests], allow_nan=False))
    except (ValueError, RecursionError):
        print(json.dumps([{"error": "无效的试算请求"}]))
