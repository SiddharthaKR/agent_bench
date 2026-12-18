/** A deadline measured in active time. */
export function createDeadline(seconds: number | undefined, onTimeout: () => void, started = Date.now()) {
	let left = seconds === undefined ? undefined : Math.max(0, seconds * 1000 - (Date.now() - started));
	let since: number | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let closed = false;
	/** Holds stop the clock until each is released; a resume inside a hold (an answered question) does not restart it. */
	let held = 0;
	const remaining = () => left === undefined ? undefined : Math.max(0, left - (since === undefined ? 0 : Date.now() - since)) / 1000;
	const pause = () => {
		if (left !== undefined) left = remaining()! * 1000;
		since = undefined;
		clearTimeout(timer);
	};
	const resume = () => {
		if (closed || held > 0 || since !== undefined || left === undefined) return;
		since = Date.now();
		timer = setTimeout(onTimeout, left);
	};
	return {
		remaining,
		pause,
		resume,
		hold() { held++; pause(); },
		release() { held = Math.max(0, held - 1); resume(); },
		close() { closed = true; clearTimeout(timer); },
	};
}
