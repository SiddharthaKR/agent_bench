@echo off
rem Shim: lets `bench` run from the app's terminal on Windows. Spaces in the path are fine.
node "%~dp0bench.mjs" %*
