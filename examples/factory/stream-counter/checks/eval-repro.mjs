process.argv[2] = "acceptance";
await import("./run.mjs");
console.log("PASS");
