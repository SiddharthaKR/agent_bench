export function compileAfterEditEnabled(id: string, enabled?: boolean): boolean {
	return enabled ?? id === "fpga";
}
