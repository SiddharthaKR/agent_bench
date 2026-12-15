import json
import os
import sys
import cocotb
import find_libpython
from cocotb import config
print(json.dumps({
    "python": sys.version.split()[0], "cocotb": cocotb.__version__, "prefix": sys.prefix, "libs": config.libs_dir,
    "libpython": find_libpython.find_libpython(), "path": [p for p in sys.path if p and os.path.isdir(p)],
}))
