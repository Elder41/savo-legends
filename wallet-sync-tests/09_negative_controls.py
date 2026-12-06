# Negative controls for 09_busy_and_stalled_body.py: each control removes one protection from a
# copy of index.html and checks that 09 then FAILS the matching cases. If a control passes, the
# test would not notice that protection disappearing.
#   python wallet-sync-tests/09_negative_controls.py ../savo-pr18
import os, sys, subprocess, tempfile
REPO = os.path.abspath(sys.argv[1])
HERE = os.path.dirname(os.path.abspath(__file__))
TEST = os.path.join(HERE, "09_busy_and_stalled_body.py")
src = open(os.path.join(REPO, "index.html"), encoding="utf-8").read()

def no_session_check_in_serverAction(s):
    i = s.index("async function serverAction")
    old = "if (mySession === sessionId) busy = false;"
    j = s.index(old, i)
    return s[:j] + "busy = false;" + s[j + len(old):]
def timer_stops_after_headers(s):
    old = "      const response = await fetch(url, { ...options, signal: controller.signal });\n"
    assert s.count(old) == 1
    return s.replace(old, old + "      clearTimeout(timer);\n")
controls = [
    ("serverAction releases busy without checking the session", no_session_check_in_serverAction,
     ["FAIL A: B's mining waited"]),
    ("time limit stops before the JSON body is read", timer_stops_after_headers,
     ["FAIL B1: stalled mining body", "FAIL B2: stalled action body", "FAIL B3: stalled upload body"]),
]
all_ok = True
for name, mutate, expected in controls:
    d = tempfile.mkdtemp()
    open(os.path.join(d, "index.html"), "w", encoding="utf-8").write(mutate(src))
    r = subprocess.run([sys.executable, "-u", TEST, d], capture_output=True, text=True, timeout=600)
    caught = r.returncode != 0 and all(any(line.startswith(e) for line in r.stdout.splitlines()) for e in expected)
    all_ok &= caught
    print(("PASS " if caught else "FAIL ") + "control detected: " + name)
print("all controls detected" if all_ok else "SOME CONTROLS NOT DETECTED")
sys.exit(0 if all_ok else 1)
