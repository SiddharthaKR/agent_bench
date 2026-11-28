// Context menu on YAML register-map files in the file tree; triggers /api/regmap generation.
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { api } from "../api.ts";

interface MenuState {
	path: string;
	x: number;
	y: number;
}

/** Wrap a file tree so right-clicking a register-map YAML file offers a Generate action. */
export function RegisterMenu({
	folder,
	refresh,
	report,
	children,
}: {
	folder: string;
	refresh: () => void;
	report: (error: unknown) => void;
	children: ReactNode;
}) {
	const [menu, setMenu] = useState<MenuState>();
	const serial = useRef(0);

	useEffect(() => {
		const close = () => {
			serial.current++;
			setMenu(undefined);
		};
		document.addEventListener("click", close);
		document.addEventListener("keydown", close);
		return () => {
			serial.current++;
			document.removeEventListener("click", close);
			document.removeEventListener("keydown", close);
		};
	}, [folder]);

	function handleContextMenu(event: MouseEvent<HTMLDivElement>): void {
		const path = (event.target as Element).closest<HTMLButtonElement>("button[title]")?.title;
		const requestId = ++serial.current;
		setMenu(undefined);
		if (!path || !/\.ya?ml$/i.test(path)) return;

		event.preventDefault();
		const { clientX: x, clientY: y } = event;
		void api.readFile(folder, path)
			.then(({ text }) => {
				if (requestId === serial.current && /^registers:\s*(?:#.*)?$/m.test(text)) {
					setMenu({ path, x, y });
				}
			})
			.catch(report);
	}

	async function handleGenerate(): Promise<void> {
		if (!menu) return;
		try {
			const outDir = window.prompt("Output folder within the project", "regmap_out");
			if (outDir === null) return;
			const response = await fetch("/api/regmap", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ folder, path: menu.path, out_dir: outDir }),
			});
			if (!response.ok) throw Error((await response.json()).error);
			refresh();
		} catch (error) {
			report(error);
		}
	}

	return (
		<div onContextMenu={handleContextMenu}>
			{children}
			{menu && (
				<div role="menu" style={{ position: "fixed", left: menu.x, top: menu.y, zIndex: 10 }}>
					<button className="btn" role="menuitem" onClick={handleGenerate}>
						Generate
					</button>
				</div>
			)}
		</div>
	);
}
