"""Convert an uploaded local file with bounded resources, no plugins or API keys."""
import os
from pathlib import Path
import resource
import sys
import zipfile
os.nice(10)

resource.setrlimit(resource.RLIMIT_AS, (512 * 1024**2, 512 * 1024**2))
resource.setrlimit(resource.RLIMIT_CPU, (45, 45))
resource.setrlimit(resource.RLIMIT_FSIZE, (4 * 1024**2, 4 * 1024**2))
resource.setrlimit(resource.RLIMIT_NOFILE, (128, 128))
source, destination = map(Path, sys.argv[1:3])
if source.stat().st_size > 20 * 1024**2:
    raise ValueError('Document too large')
if zipfile.is_zipfile(source):
    with zipfile.ZipFile(source) as archive:
        info = archive.infolist()
        if len(info) > 10000 or sum(x.file_size for x in info) > 200 * 1024**2:
            raise ValueError('Archive expansion limit exceeded')
if source.suffix in {'.txt', '.md', '.csv', '.json'}:
    text = source.read_text(encoding='utf-8-sig', errors='replace')
else:
    from markitdown import MarkItDown
    text = MarkItDown(enable_plugins=False).convert(str(source)).text_content
if not text.strip():
    raise ValueError('No text layer; OCR is not enabled')
if len(text.encode('utf-8')) > 4 * 1024**2:
    raise ValueError('Converted text exceeds output limit')
temporary = destination.with_suffix('.tmp')
temporary.write_text(text, encoding='utf-8')
os.chmod(temporary, 0o600)
os.replace(temporary, destination)
