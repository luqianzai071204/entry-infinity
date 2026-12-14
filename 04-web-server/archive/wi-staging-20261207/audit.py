import subprocess, pathlib, hashlib

def run(cmd):
    r = subprocess.run(cmd, shell=True, capture_output=True, text=True)
    return (r.stdout + r.stderr).strip()

print("=== nginx ===")
print(run("nginx -t 2>&1 | tail -1"))

print("\n=== services ===")
print(run("systemctl list-units --type=service --state=running | grep -iE 'entry|infinity|calibre|nginx|node' | awk '{print $1, $4}'"))

print("\n=== theme files ===")
for p in ["<srv-dir>/entryinfinity-theme/ei-type.css",
          "<srv-dir>/entryinfinity-theme/ei-dsh.css",
          "<srv-dir>/entryinfinity-theme/ei-calibre.css",
          "<srv-dir>/web-entryinfinity/releases/20261205-knowledge-p3/public/wi-skin.css",
          "<srv-dir>/web-entryinfinity/releases/20261205-knowledge-p3/public/entry-ui.js",
          "<srv-dir>/web-entryinfinity/releases/20261205-knowledge-p3/public/pdlm/index.html",
          "<srv-dir>/web-entryinfinity/releases/20261205-knowledge-p3/public/fonts/MiSansVF.woff2"]:
    q = pathlib.Path(p)
    if q.exists():
        st = q.stat()
        h = hashlib.md5(q.read_bytes()).hexdigest()[:10]
        print(p, "size=", st.st_size, "md5=", h)
    else:
        print(p, "MISSING")

print("\n=== http ===")
URLS = ["/", "/wi-skin.css", "/ei-type.css", "/ei-dsh.css", "/ei-calibre.css",
        "/fonts/MiSansVF.woff2", "/entry-ui.js", "/pdlm/", "/calibre/", "/harness/"]
for u in URLS:
    cmd = "curl -sk -o /dev/null -D - https://entryinfinity.xyz" + u + " | tr -d '\\r' | grep -iE 'HTTP/|content-type|cache-control|content-length' | tr '\\n' ' '"
    print(u, "->", run(cmd))

print("\n=== backups ===")
print(run("ls -1 /etc/nginx/sites-enabled/*.bak* 2>/dev/null; ls -1 <srv-dir>/web-entryinfinity/releases/20261205-knowledge-p3/public/pdlm/*.bak* 2>/dev/null"))
