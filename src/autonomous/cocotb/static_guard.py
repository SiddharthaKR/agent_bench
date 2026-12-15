"""Static rules for a model-written cocotb public bench. Usage: python -I static_guard.py <bench.py> <contract.json>
Prints a JSON list of problem strings; an empty list means the source passes. Parallels the SystemVerilog guards."""
import ast
import json
import sys

ALLOWED_IMPORTS = {"cocotb", "bench_contract", "random", "math", "collections", "itertools", "functools", "typing", "dataclasses", "enum", "fractions"}
FORBIDDEN_NAMES = {"open", "exec", "eval", "compile", "__import__", "input", "breakpoint", "globals", "locals", "vars", "getattr", "setattr", "delattr", "print", "memoryview", "os", "sys", "subprocess", "socket"}
BAD_DECORATOR_KW = {"skip", "expect_fail", "expect_error"}


def scan(source, contract):
    problems = []
    try:
        tree = ast.parse(source)
    except SyntaxError as e:
        return ["Python syntax error at line %s: %s" % (e.lineno, e.msg)]
    tests = 0
    check_calls = 0
    strings = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for a in node.names:
                if a.name.split(".")[0] not in ALLOWED_IMPORTS:
                    problems.append("Import of %s is not allowed in a public bench (allowed: %s)." % (a.name, ", ".join(sorted(ALLOWED_IMPORTS))))
        elif isinstance(node, ast.ImportFrom):
            if node.level or (node.module or "").split(".")[0] not in ALLOWED_IMPORTS:
                problems.append("Import from %s is not allowed in a public bench." % (node.module or "."))
        elif isinstance(node, ast.Name):
            if node.id in FORBIDDEN_NAMES:
                problems.append("Name %s (line %d) is not allowed: a public bench has no file, process, print or reflection access. Report only through bench_contract.check." % (node.id, node.lineno))
        elif isinstance(node, ast.Attribute):
            if node.attr.startswith("__") and node.attr.endswith("__") and node.attr not in ("__name__",):
                problems.append("Dunder attribute %s (line %d) is not allowed." % (node.attr, node.lineno))
        elif isinstance(node, ast.Constant) and isinstance(node.value, str):
            strings.add(node.value)
            if "TB_DONE" in node.value or node.value.lstrip().startswith(("CHECK ", "DETAIL ")):
                problems.append("The string %r (line %d) imitates a harness verdict line; report through bench_contract.check." % (node.value[:30], node.lineno))
        elif isinstance(node, (ast.If, ast.While)):
            t = node.test
            if isinstance(t, ast.Constant) and not t.value:
                problems.append("A constant-false condition (line %d) disables the code it guards; skipped cases cannot pass." % node.lineno)
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            for d in node.decorator_list:
                if isinstance(d, ast.Call) and isinstance(d.func, ast.Attribute) and d.func.attr == "test":
                    tests += 1
                    for kw in d.keywords:
                        if kw.arg in BAD_DECORATOR_KW:
                            problems.append("cocotb.test(%s=...) (line %d) skips or inverts a test; not allowed." % (kw.arg, d.lineno))
                elif isinstance(d, ast.Attribute) and d.attr == "test":
                    tests += 1
        if isinstance(node, ast.Call):
            f = node.func
            name = f.id if isinstance(f, ast.Name) else f.attr if isinstance(f, ast.Attribute) else None
            if name == "check":
                check_calls += 1
                if len(node.args) >= 2 and isinstance(node.args[1], ast.Constant) and node.args[1].value:
                    problems.append("check() at line %d is given a constant true condition; it can never fail." % node.lineno)
    if tests == 0:
        problems.append("The bench defines no @cocotb.test() function.")
    if check_calls == 0:
        problems.append("The bench never calls bench_contract.check(): there is nothing that can fail.")
    for rid in contract.get("requirements", []):
        if rid not in strings and not any(rid in s for s in strings):
            problems.append("Requirement %s is never referenced in a check() call, so nothing can report on it." % rid)
    return problems


if __name__ == "__main__":
    src = open(sys.argv[1], encoding="utf8").read()
    contract = json.loads(sys.argv[2]) if len(sys.argv) > 2 else {}
    print(json.dumps(scan(src, contract)))
