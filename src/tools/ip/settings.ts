export function ipPinsEnabled(id: string, enabled?: boolean): boolean {
	return enabled ?? id === "fpga";
}
