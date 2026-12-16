export function desktopLanguage(args = [], metadata = {}) {
	if (args.includes("--japanese")) return "ja";
	if (args.includes("--english")) return "en";
	return metadata.agentBenchUiLanguage === "ja" ? "ja" : "en";
}

export function localizedAppUrl(url, language) {
	const target = new URL(url);
	if (language === "ja") target.searchParams.set("lang", "ja");
	return target.href;
}
