export function compileAfterEditEnabled(id: string, fileValue?: boolean, globalValue?: boolean): boolean {
	if (globalValue === false) return false;
	if (globalValue === true) return fileValue ?? (id === "fpga");
	return fileValue ?? false;
}
