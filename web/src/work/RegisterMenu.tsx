import { useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "../api.ts";

export function RegisterMenu({ folder, refresh, report, children }: { folder: string; refresh: () => void; report: (e: unknown) => void; children: ReactNode }) {
	const [menu, setMenu] = useState<{ path: string; x: number; y: number }>();
	const serial = useRef(0);
	useEffect(() => {
		const close = () => { serial.current++; setMenu(undefined); };
		document.addEventListener("click", close); document.addEventListener("keydown", close);
		return () => { serial.current++; document.removeEventListener("click", close); document.removeEventListener("keydown", close); };
	}, [folder]);
	return <div onContextMenu={e => {
		const path = (e.target as Element).closest<HTMLButtonElement>("button[title]")?.title;
		const id = ++serial.current;
		setMenu(undefined);
		if (!path || !/\.ya?ml$/i.test(path)) return;
		e.preventDefault(); const { clientX: x, clientY: y } = e;
		void api.readFile(folder, path).then(({ text }) => {
			if (id === serial.current && /^registers:\s*(?:#.*)?$/m.test(text)) setMenu({ path, x, y });
		}).catch(report);
	}}>{children}{menu && <div role="menu" style={{ position: "fixed", left: menu.x, top: menu.y, zIndex: 10 }}>
		<button className="btn" role="menuitem" onClick={async () => {
			try {
				const out = window.prompt("Output folder within the project", "regmap_out");
				if (out === null) return;
				const res = await fetch("/api/regmap", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ folder, path: menu.path, out_dir: out }) });
				if (!res.ok) throw Error((await res.json()).error);
				refresh();
			} catch (e) { report(e); }
		}}>Generate</button></div>}</div>;
}

