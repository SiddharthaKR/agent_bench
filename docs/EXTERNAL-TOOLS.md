# Optional development tools

## Bundled with the desktop app

The Windows and Linux desktop builds ship ripgrep 14.1.1, and the Linux build also ships Verilator 4.038 (Ubuntu 22.04 package; needs glibc 2.29+ and perl, which Linux hosts have). `npm run desktop:dist` runs `node scripts/fetch-tools.mjs`, which downloads each pinned file, checks its SHA-256 and puts it in `vendor/tools/<platform>/` (ignored by git) with its licence texts and `THIRD-PARTY.txt`. If Node cannot download a file, `curl` is tried, which uses `https_proxy` and the system's certificates. A tool that still cannot be fetched, or whose SHA-256 is wrong, is left out: the build goes on and shows a warning with the reason (the last lines of `scripts/linux/build-desktop.sh`), and the next build tries again. The app adds `resources/tools` **after** the user's PATH, so an installation of your own is always used first; `VERILATOR_ROOT` is set only for the bundled Verilator. Windows has no official Verilator build, so it is not bundled there. Icarus is not bundled: install it as below. A development checkout uses `vendor/tools/<platform>/` once fetched.

Agent Bench uses tools installed on the host. It does not download executables or change the system PATH at runtime. Both English and Japanese editions share this behavior.

## Project search

`search_code` can use `rg` from the app process's PATH. A trusted, absolute executable path can be supplied with `AGENT_BENCH_RG`. Set `AGENT_BENCH_SEARCH_BACKEND=typescript` to disable native acceleration. No npm dependency or bundled executable is required. This also works when ripgrep is absent: the TypeScript search remains available.

The shared scanner selects project files, preserves ordering and output limits, and formats results. For at least 64 selected files, compatible case-sensitive text searches use ripgrep as a prefilter; JavaScript still verifies every reported line. Regexes, case-insensitive searches and incompatible Unicode patterns use TypeScript directly. Missing executables, unsupported flags, errors, oversized output and timeouts fall back. User ripgrep configuration and ignore rules cannot change the file scope. Generated folders and symbolic links retain the shared scanner's rules.

Install only if missing: Windows has official portable ripgrep releases or `winget install BurntSushi.ripgrep.MSVC`; Debian/Ubuntu uses `sudo apt install ripgrep`. Menu-launched apps need the executable on their inherited PATH or an explicit `AGENT_BENCH_RG` path. Never point a distributed installation at a developer's private Codex/Claude directory. See the [ripgrep project](https://github.com/BurntSushi/ripgrep).

## RTL lint and simulation

For an XPR project, Auto lint prefers native Vivado RTL lint on an isolated copy. Installing Verilator does not change that preference. Explicit engine selections are honored; an unavailable requested engine is incomplete, never a clean pass. Built-in text checks retain their limited-coverage label. Icarus simulation is a separate behavioral check.

On Linux, install missing tools with the host package manager, for example `sudo apt install --no-install-recommends verilator iverilog`. The existing `scripts/linux/setup.sh --check` reports optional tools without installing anything. Existing `commands.lint` configuration is preserved; the shipped command is `verilator --lint-only -Wall {files}`. Do not silently change warnings or language flags to make checks pass.

On Windows, use an existing native installation when available. WSL Verilator is a Linux installation and is not treated as a native Windows executable. An explicitly selected WSL installation can be configured in `commands.lint`, for example `["wsl.exe", "-d", "Ubuntu-22.04", "--", "verilator", "--lint-only", "-Wall", "{files}"]`; validate the working directory and file paths on that host. Agent Bench does not automatically choose a WSL distribution or install a second toolchain. A native Windows host without Verilator continues to report it unavailable. Native Vivado remains preferred for XPR Auto lint.

The [Verilator installation guide](https://verilator.org/guide/latest/install.html) describes supported platforms and package installation. Version capabilities vary: a successful smoke check on an older distribution package does not establish support for every SystemVerilog feature.
