export function start(): Promise<{
	url: string;
	seenAuth: (string | undefined)[];
	close(): Promise<void>;
}>;
