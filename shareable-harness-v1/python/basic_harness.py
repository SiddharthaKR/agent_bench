"""A basic Verilog harness in one Python file: model, tools, hints, skills, RAG and the loop.

Standard library only (Python 3.9+). Read it top to bottom; the guide in
python/README.md builds it up in the same order.

    python basic_harness.py compare --server 187 --model <ID>
    python basic_harness.py harness --server 187 --model <ID> --skills auto --rag ../skills

It is the same idea as the Node kit (bench.mjs), kept small for teaching. The
Node kit is the reference: it has the recorded replay, traces and tests.
"""

import argparse, json, math, os, re, shutil, subprocess, sys, tempfile, time, urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
KIT = HERE.parent

# --------------------------------------------------------------------------
# 1. MODEL: one function that sends messages to an OpenAI-compatible server.
# --------------------------------------------------------------------------

def server_url(server):
    url = os.environ.get(f"HARNESS_SERVER_{server}")
    if not url:
        sys.exit(f"Set HARNESS_SERVER_{server} to the server's OpenAI-compatible URL, for example http://<host>:1234/v1")
    return url.rstrip("/")

def call(url, path, body=None, key=None, seconds=120):
    headers = {"Content-Type": "application/json"}
    if key:
        headers["Authorization"] = f"Bearer {key}"
    data = json.dumps(body).encode() if body is not None else None
    with urllib.request.urlopen(urllib.request.Request(url + path, data, headers), timeout=seconds) as r:
        return json.load(r)

def chat(server, model, messages, seconds=120):
    key = os.environ.get(f"HARNESS_SERVER_{server}_API_KEY")
    reply = call(server_url(server), "/chat/completions",
                 {"model": model, "messages": messages, "temperature": 0, "max_tokens": 4096}, key, seconds)
    return reply["choices"][0]["message"]["content"] or ""

# --------------------------------------------------------------------------
# 2. TOOLS: programs the harness runs on every draft. The model never calls
#    them; it only sees their result. Add your own to EXTRA_TOOLS.
# --------------------------------------------------------------------------

IVERILOG = os.environ.get("IVERILOG", "iverilog")
VVP = os.environ.get("VVP", "vvp")

def run(cmd, cwd):
    try:
        p = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, timeout=10)
        return p.returncode, p.stdout + p.stderr
    except FileNotFoundError:
        sys.exit(f"Cannot run {cmd[0]}. Install Icarus Verilog 12+ and put iverilog and vvp on PATH.")
    except subprocess.TimeoutExpired:
        return 1, "timeout after 10 s (infinite loop?)"

def simulate(code, testbenches, workdir):
    """Compile the design with the testbenches and run it. Returns (verdict, log)."""
    Path(workdir).mkdir(parents=True, exist_ok=True)
    (Path(workdir) / "TopModule.sv").write_text(code + "\n")
    top = ["-s", "tb"] if testbenches else ["-s", "TopModule"]
    status, log = run([IVERILOG, "-g2012", "-Wall", "-Wno-timescale", *top, "-o", "sim.out",
                       *[str(Path(t).resolve()) for t in testbenches], "TopModule.sv"], workdir)
    if status != 0:
        return "COMPILE_ERROR", log
    if not testbenches:
        return "PASS", log
    status, log = run([VVP, "sim.out"], workdir)
    found = re.findall(r"^Mismatches:\s*(\d+)\s+in\s+(\d+)\s+samples", log, re.M)
    if len(found) == 1:
        return ("PASS" if found[0][0] == "0" else "MISMATCH"), log
    fatal = re.search(r"^(FATAL|ERROR):.*$", log, re.M)
    return ("MISMATCH" if fatal else "TOOL_ERROR"), log

def yosys_synth(code, workdir):
    """Example extra tool: does the design synthesize? Needs yosys on PATH."""
    status, log = run(["yosys", "-q", "-p", "read_verilog -sv TopModule.sv; synth -top TopModule"], workdir)
    return status == 0, log

EXTRA_TOOLS = []          # for example: EXTRA_TOOLS = [yosys_synth]

# --------------------------------------------------------------------------
# 3. HINTS: one line that explains a compiler message. Sent next to the error.
# --------------------------------------------------------------------------

HINTS = [
    (r"is not a valid l-value", "only a reg can be assigned in an always block; a wire needs assign."),
    (r"Unable to bind wire/reg/memory", "this name is not declared in this module."),
    (r"Syntax in assignment statement l-value", "check the line above for a missing semicolon or end."),
    (r"concatenation operand.*has indefinite width", "inside { } every constant needs a size, for example 4'd14."),
    (r"Include file .+ not found", "do not use `include; write one self-contained module."),
]

def hints_for(log):
    return [fix for pattern, fix in HINTS if re.search(pattern, log)][:2]

# --------------------------------------------------------------------------
# 4. SKILLS: whole guides from ../skills/*.md, either preloaded into the
#    prompt (auto, all, names) or offered as a menu the model asks from.
# --------------------------------------------------------------------------

def load_skills(folder=KIT / "skills"):
    skills = []
    for f in sorted(Path(folder).glob("*.md")):
        text = f.read_text(encoding="utf8").replace("\r\n", "\n")
        head = re.match(r"^---\n(.*?)\n---\n", text, re.S)
        field = lambda k: (re.search(rf"^{k}:\s*(.*)$", head.group(1), re.M) or [None, ""])[1].strip() if head else ""
        skills.append({"name": field("name") or f.stem, "description": field("description"),
                       "match": field("match"), "body": text[head.end():].strip() if head else text})
    return skills

def preload_skills(choice, spec, skills):
    if not choice or choice == "ondemand":
        return []
    if choice == "all":
        return skills
    if choice == "auto":
        return [s for s in skills if s["match"] and re.search(s["match"], spec, re.I)]
    names = [n.strip() for n in choice.split(",")]
    unknown = [n for n in names if n not in {s["name"] for s in skills}]
    if unknown:
        sys.exit(f"Unknown skill {', '.join(unknown)}. Available: {', '.join(s['name'] for s in skills)}")
    return [s for s in skills if s["name"] in names]

def skill_text(skill):
    return f"\n## Skill: {skill['name']}\n{skill['body']}\n"

def skill_menu(skills):
    lines = "\n".join(f"- {s['name']}: {s['description']}" for s in skills)
    return ("\nSkill guides you can read before writing code:\n" + lines +
            "\nTo read one, reply with only the line  SKILL: <name>. Otherwise answer directly.\n")

# --------------------------------------------------------------------------
# 5. RAG: split a folder of documents into paragraphs, and add the few
#    paragraphs that share the most rare words with the spec.
# --------------------------------------------------------------------------

def words(text):
    return re.findall(r"[a-z_][a-z0-9_]+", text.lower())

def build_index(folder):
    chunks = []
    for f in sorted(Path(folder).rglob("*")):
        if f.suffix.lower() in {".md", ".txt"}:
            text = re.sub(r"^---\n.*?\n---\n", "", f.read_text(encoding="utf8", errors="ignore").replace("\r\n", "\n"), flags=re.S)
            for para in re.split(r"\n\s*\n", text):
                if len(para.strip()) > 40:
                    chunks.append({"source": f.name, "text": para.strip(), "words": set(words(para))})
    df = {}
    for c in chunks:
        for w in c["words"]:
            df[w] = df.get(w, 0) + 1
    idf = {w: math.log(len(chunks) / n) for w, n in df.items()}
    return chunks, idf

def retrieve(index, query, k=3):
    chunks, idf = index
    q = set(words(query))
    scored = sorted(((sum(idf.get(w, 0) for w in q & c["words"]), i) for i, c in enumerate(chunks)), reverse=True)
    return [chunks[i] for score, i in scored[:k] if score > 0]

def rag_text(found):
    if not found:
        return ""
    return "\nReference notes (may or may not apply):\n" + "\n\n".join(f"[{c['source']}] {c['text']}" for c in found) + "\n"

# --------------------------------------------------------------------------
# 6. PROMPTS: raw uses VerilogEval's own prompt; the harness adds rules.
# --------------------------------------------------------------------------

SYSTEM = "\nYou are a Verilog RTL designer that only writes code using correct Verilog syntax.\n"
SUFFIX = "\nEnclose your code with [BEGIN] and [DONE]. Only output the code snippet\nand do NOT output anything else.\n"
RULES = """
Rules that avoid the most common mistakes:
- Use exactly the module name and ports the spec gives. No clock in the spec means combinational logic.
- A signal assigned inside an always block must be declared reg. Declare it "output reg" if an always block drives it.
- Declare every wire, reg, integer and localparam at module level, never inside always.
- Use <= in clocked blocks and = in combinational blocks. Give each reg exactly one driver.
- Give combinational outputs a default so no latch is inferred.
- Synchronous reset: always @(posedge clk) with if (reset) inside.
- Size every constant, for example 4'd9 or 1'b0.
"""

def extract_code(reply):
    for pattern in (r"\[BEGIN\](.*?)\[DONE\]", r"```[^\n]*\n(.*?)```", r"(\bmodule\s+TopModule\b.*\bendmodule\b)"):
        m = re.search(pattern, reply, re.S)
        if m:
            return m.group(1).strip()
    return ""

def refuse(code):
    """Keep generated code from printing its own verdict or stopping the simulation."""
    if not re.search(r"\bmodule\s+TopModule\b", code):
        return "Submit a complete module named TopModule."
    if "`" in re.sub(r"^\s*`timescale.*$", "", code, flags=re.M):
        return "Do not use preprocessor directives."
    allowed = {"$signed", "$unsigned", "$clog2", "$bits"}
    bad = [t for t in re.findall(r"\$[a-zA-Z_]\w*", code) if t not in allowed]
    return f"Remove the system task {bad[0]}." if bad else ""

# --------------------------------------------------------------------------
# 7. THE LOOP: write, check with tools, send back error + hint, revise, judge.
# --------------------------------------------------------------------------

def solve(task, mode, ask, drafts=3, skills=None, skill_choice=None, index=None, log=print):
    spec = Path(task["spec"]).read_text(encoding="utf8").strip()
    system = SYSTEM + (RULES if mode == "harness" else "")
    used = preload_skills(skill_choice, spec, skills or [])
    system += "".join(skill_text(s) for s in used)
    if skill_choice == "ondemand":
        system += skill_menu(skills)
    if index:
        found = retrieve(index, spec)
        system += rag_text(found)
        if found:
            log(f"    rag: {', '.join(c['source'] for c in found)}")
    messages = [{"role": "system", "content": system},
                {"role": "user", "content": f"\nQuestion:\n{spec}\n{SUFFIX}\nAnswer:\n"}]
    work = Path(tempfile.mkdtemp(prefix=f"{task['id']}-{mode}-"))
    code = ""
    for draft in range(1, (1 if mode == "raw" else drafts) + 1):
        reply = ask(messages)
        want = re.match(r"^\s*SKILL:\s*([\w.-]+)\s*$", reply)
        if want and skill_choice == "ondemand":            # the model asked for a skill
            asked = next((s for s in skills if s["name"] == want.group(1)), None)
            messages[0]["content"] += skill_text(asked) if asked else f"\n(No skill named {want.group(1)}.)\n"
            used += [asked] if asked else []
            log(f"    draft {draft}: model asked for skill {want.group(1)}")
            reply = ask(messages)
        code = extract_code(reply)
        if mode == "raw":
            break
        problem = refuse(code)
        if problem:
            verdict, report = "REFUSED", problem
        else:
            public = [task["public"]] if task.get("public") else []
            verdict, report = simulate(code, public, work / f"draft-{draft}")
            for tool in EXTRA_TOOLS if verdict == "PASS" else []:
                ok, tool_log = tool(code, work / f"draft-{draft}")
                if not ok:
                    verdict, report = f"CHECK_FAILED ({tool.__name__})", tool_log
                    break
        log(f"    draft {draft}: {verdict}")
        if verdict == "PASS":
            break
        hints = hints_for(report)
        for h in hints:
            log(f"      hint: {h}")
        lines = [l.replace(str(work), "") for l in report.splitlines() if l.strip()][:8]
        feedback = "\n".join([f"Your design failed the check: {verdict}.", *lines,
                              *[f"Hint: {h}" for h in hints],
                              "Fix it and return the entire corrected TopModule between [BEGIN] and [DONE]."])
        messages[2:] = [{"role": "assistant", "content": reply}, {"role": "user", "content": feedback}]
    # The hidden judge: the model never saw these files or their output.
    verdict, _ = simulate(code, task["judge"], work / "judge") if code and not refuse(code) else ("NO_CODE", "")
    shutil.rmtree(work, ignore_errors=True)
    return verdict, [s["name"] for s in used]

# --------------------------------------------------------------------------
# 8. TASKS and the command line.
# --------------------------------------------------------------------------

def demo_tasks():
    return [{"id": d.name, "spec": d / "spec.md", "public": d / "public.sv", "judge": [d / "judge.sv"]}
            for d in sorted((KIT / "tasks").iterdir()) if d.is_dir()]

def verilog_eval_tasks(checkout, split):
    data = Path(checkout) / "dataset_spec-to-rtl"
    if not data.is_dir():
        sys.exit(f"No VerilogEval dataset at {data}. Clone https://github.com/NVlabs/verilog-eval first.")
    ids = sorted(p.name[:-len("_prompt.txt")] for p in data.glob("*_prompt.txt"))
    keep = [i for n, i in enumerate(ids) if split == "all" or ((n + 1) % 4 == 0) == (split == "dev")]
    return [{"id": i, "spec": data / f"{i}_prompt.txt", "judge": [data / f"{i}_test.sv", data / f"{i}_ref.sv"]} for i in keep]

def main():
    p = argparse.ArgumentParser(description="A basic Verilog harness: raw vs harness on the same model.")
    p.add_argument("command", choices=["raw", "harness", "compare", "models"])
    p.add_argument("--server", choices=["127", "187"], required=True)
    p.add_argument("--model")
    p.add_argument("--verilogeval", help="VerilogEval checkout (default: the two demo tasks)")
    p.add_argument("--split", choices=["dev", "heldout", "all"], default="dev")
    p.add_argument("--limit", type=int)
    p.add_argument("--drafts", type=int, default=3)
    p.add_argument("--skills", help="auto, all, ondemand, or names separated by commas")
    p.add_argument("--rag", help="folder of .md/.txt documents to retrieve from")
    a = p.parse_args()

    tasks = verilog_eval_tasks(a.verilogeval, a.split) if a.verilogeval else demo_tasks()
    ids = [m["id"] for m in call(server_url(a.server), "/models")["data"]]
    if a.command == "models":
        print("\n".join(ids)); return
    if a.model not in ids:
        sys.exit(f"Pick --model from: {', '.join(ids)}")
    skills = load_skills() if a.skills else []
    index = build_index(a.rag) if a.rag else None
    ask = lambda messages: chat(a.server, a.model, messages)
    arms = ["raw", "harness"] if a.command == "compare" else [a.command]
    passed = {arm: 0 for arm in arms}
    tasks = tasks[:a.limit] if a.limit else tasks
    for task in tasks:
        print(task["id"])
        for arm in arms:
            start = time.time()
            verdict, used = solve(task, arm, ask, a.drafts, skills, a.skills, index)
            passed[arm] += verdict == "PASS"
            print(f"  {arm:8} judge: {verdict:14} {time.time() - start:5.1f} s" + (f"  skills: {', '.join(used)}" if used else ""))
    print("\nResult (hidden judge)")
    for arm in arms:
        print(f"  {arm:8} {passed[arm]}/{len(tasks)} passed")

if __name__ == "__main__":
    main()
