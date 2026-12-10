// The factory example accepts standalone synthesizable RTL and a text-only bench.
// Reject directives before handing HDL to the preprocessor. These fixtures need
// neither external includes, native library imports, nor simulator file I/O.
export function checkPortableHdl(text, bench = false) {
	// Keep strings intact so comment-like text in a string cannot hide a later source token.
	const source = text.replace(/"(?:[^"\\\r\n]|\\[^\r\n])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g,
		token => token.startsWith("/") ? token.replace(/[^\r\n]/g, " ") : token);
	const withoutTimescale = source.replace(/^\s*`timescale[ \t]+\d+(?:fs|ps|ns|us|ms|s)[ \t]*\/[ \t]*\d+(?:fs|ps|ns|us|ms|s)[ \t]*$/gm, "");
	if (/[`\\]|\b(?:import|export|program|bind|force|release)\b/.test(withoutTimescale)) {
		throw new Error("Fixture HDL must be standalone and use the fixture's public interface");
	}
	const allowed = new Set(["$clog2", "$signed", "$unsigned", "$bits"]);
	if (bench) for (const token of ["$display", "$fatal", "$finish", "$time", "$error"]) allowed.add(token);
	for (const [call] of source.matchAll(/\$[\w$]+/g)) {
		if (!allowed.has(call)) throw new Error("Unsupported simulator task in fixture HDL: " + call);
	}
}
