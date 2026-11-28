export interface ResultsTsvRow {
	when: string;
	run: string;
	suite: string;
	task: string;
	server: string;
	model: string;
	mode: string;
	verdict: string;
	pass: boolean;
	seconds: number;
	modelCalls: number;
	tokens: number;
}

export function loadResultsTsv(filePath: string, suite?: string): ResultsTsvRow[];
export function formatRtllmReport(rows: ResultsTsvRow[]): string;
