const HDL = /\.(?:v|sv|vh|svh)$/i;

/**
 * Whether saves are compiled automatically. One answer for the app, the CLI and the evaluator.
 * An explicit false (run switch or agent file) always wins. A factory step that owns an HDL file
 * is checked by default; other profiles keep their old defaults. Checking is not permission to call a compile tool.
 */
export function compileAfterEditEnabled(id: string, fileValue?: boolean, globalValue?: boolean, factoryOutputs?: readonly string[]): boolean {
	if (globalValue === false || fileValue === false) return false;
	if (factoryOutputs?.some((file) => HDL.test(file))) return true;
	if (globalValue === true) return fileValue ?? (id === "fpga");
	return fileValue ?? false;
}
