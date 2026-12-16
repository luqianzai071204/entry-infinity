import pathlib, shutil, sys, subprocess

P = pathlib.Path("/etc/nginx/sites-enabled/entryinfinity.xyz")
BAK = pathlib.Path(str(P) + ".bak-20261208-type")
src = P.read_text(encoding="utf-8", errors="replace")

if "ei-type.css" in src:
    print("SKIP: already patched")
    sys.exit(0)

ANCHOR = "    location = /ei-dsh.css {"
BLOCK = """    location = /ei-type.css {
        alias <srv-dir>/entryinfinity-theme/ei-type.css;
        default_type text/css;
        add_header Cache-Control "no-cache";
    }

"""
if ANCHOR not in src:
    print("FAIL: ei-dsh.css anchor missing")
    sys.exit(2)

shutil.copy2(P, BAK)
dst = src.replace(ANCHOR, BLOCK + ANCHOR, 1)
P.write_text(dst, encoding="utf-8")
print("PATCHED:", BAK)

r = subprocess.run(["nginx", "-t"], capture_output=True, text=True)
print((r.stdout + r.stderr).strip().splitlines()[-1])
if r.returncode != 0:
    shutil.copy2(BAK, P)
    print("REVERTED")
    sys.exit(3)
