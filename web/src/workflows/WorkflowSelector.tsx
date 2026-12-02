import { useEffect, useMemo, useRef, useState } from "react";
import type { Workflow, WorkflowStarter } from "../../../src/shared/api.ts";
import { groupWorkflows, nextHighlightIndex } from "./selector.ts";

export function WorkflowSelector({ workflows, starters = [], selectedId, evalLoaded, disabled = false, initiallyOpen = false, onSelect, onAddStarter }: {
	workflows: readonly Workflow[];
	starters?: readonly WorkflowStarter[];
	selectedId: string;
	evalLoaded: boolean;
	disabled?: boolean;
	/** For tests: render the dropdown already open. */
	initiallyOpen?: boolean;
	onSelect: (id: string) => void;
	onAddStarter?: (id: string) => void;
}) {
	const [open, setOpen] = useState(initiallyOpen);
	const [query, setQuery] = useState("");
	const [highlight, setHighlight] = useState(-1);
	const rootRef = useRef<HTMLDivElement>(null);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const searchRef = useRef<HTMLInputElement>(null);
	const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);

	const current = workflows.find((item) => item.id === selectedId);
	const groups = useMemo(() => groupWorkflows(workflows, query, evalLoaded), [workflows, query, evalLoaded]);
	const flat = useMemo(() => groups.flatMap((group) => group.items), [groups]);
	const filteredStarters = useMemo(() => {
		const q = query.trim().toLowerCase();
		return q ? starters.filter((item) => `${item.name} ${item.description}`.toLowerCase().includes(q)) : [...starters];
	}, [starters, query]);
	const choiceCount = flat.length + filteredStarters.length;

	useEffect(() => {
		if (!open) return;
		const onDown = (event: MouseEvent) => {
			if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
		};
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				setOpen(false);
				triggerRef.current?.focus();
			}
		};
		document.addEventListener("mousedown", onDown);
		document.addEventListener("keydown", onKey);
		return () => {
			document.removeEventListener("mousedown", onDown);
			document.removeEventListener("keydown", onKey);
		};
	}, [open]);

	useEffect(() => {
		if (open) {
			setQuery("");
			const currentIndex = workflows.findIndex((item) => item.id === selectedId);
			setHighlight(currentIndex >= 0 ? currentIndex : 0);
			requestAnimationFrame(() => searchRef.current?.focus());
		}
	}, [open, selectedId, workflows]);

	useEffect(() => {
		if (!open) return;
		setHighlight(choiceCount > 0 ? 0 : -1);
	}, [query, open, choiceCount]);

	useEffect(() => {
		if (open && highlight >= 0) {
			optionRefs.current[highlight]?.scrollIntoView?.({ block: "nearest" });
		}
	}, [open, highlight]);

	const choose = (id: string) => {
		setOpen(false);
		onSelect(id);
	};
	const addStarter = (id: string) => {
		setOpen(false);
		onAddStarter?.(id);
	};

	const onKeyDown = (event: React.KeyboardEvent) => {
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			event.preventDefault();
			setHighlight((prev) => nextHighlightIndex(prev, choiceCount, event.key as "ArrowDown" | "ArrowUp"));
		} else if (event.key === "Enter" && highlight >= 0) {
			event.preventDefault();
			if (highlight < flat.length && flat[highlight]) choose(flat[highlight].id);
			else if (filteredStarters[highlight - flat.length]) addStarter(filteredStarters[highlight - flat.length]!.id);
		} else if (event.key === "Escape") {
			event.preventDefault();
			setOpen(false);
			triggerRef.current?.focus();
		}
	};

	let optionIndex = 0;

	return (
		<div className="wf-selector" ref={rootRef}>
			<button
				ref={triggerRef}
				type="button"
				className="input wf-selector-button"
				aria-label="Workflow"
				aria-haspopup="listbox"
				aria-expanded={open}
				disabled={disabled || (workflows.length === 0 && starters.length === 0)}
				onClick={() => setOpen((prev) => !prev)}
			>
				<span className="wf-selector-title">{current ? (current.name || "Unnamed workflow") : starters.length ? "Add a starter…" : "No workflows"}</span>
				<span aria-hidden="true">▾</span>
			</button>
			{open && (
				<div className="wf-selector-menu" onKeyDown={onKeyDown}>
					<input
						ref={searchRef}
						type="search"
						className="input wf-selector-search"
						placeholder="Search workflows"
						aria-label="Search workflows"
						value={query}
						onChange={(event) => setQuery(event.target.value)}
					/>
					<div className="wf-selector-list" role="listbox" aria-label="Workflows">
						{groups.map((group) => (
							<div key={group.id} className="wf-selector-section">
								<div className="wf-selector-group" role="presentation">{group.label}</div>
								{group.items.map((item) => {
									const index = optionIndex++;
									const isSelected = item.id === selectedId;
									const isHighlighted = index === highlight;
									return (
										<button
											key={item.id}
											ref={(el) => { optionRefs.current[index] = el; }}
											type="button"
											role="option"
											aria-selected={isSelected}
											className={`wf-selector-option${isSelected ? " is-selected" : ""}${isHighlighted ? " is-highlighted" : ""}`}
											onMouseEnter={() => setHighlight(index)}
											onClick={() => choose(item.id)}
										>
											<span className="wf-selector-option-name">{item.name || "Unnamed workflow"}</span>
											{item.description && <span className="small muted wf-selector-option-desc">{item.description}</span>}
										</button>
									);
								})}
							</div>
						))}
						{filteredStarters.length > 0 && <div className="wf-selector-section">
							<div className="wf-selector-group" role="presentation">Add a starter…</div>
							{filteredStarters.map((item) => {
								const index = optionIndex++;
								return <button
									key={`starter:${item.id}`}
									ref={(el) => { optionRefs.current[index] = el; }}
									type="button"
									role="option"
									aria-selected="false"
									className={`wf-selector-option${index === highlight ? " is-highlighted" : ""}`}
									onMouseEnter={() => setHighlight(index)}
									onClick={() => addStarter(item.id)}
								>
									<span className="wf-selector-option-name">{item.name}</span>
									<span className="small muted wf-selector-option-desc">{item.description}</span>
								</button>;
							})}
						</div>}
						{groups.length === 0 && filteredStarters.length === 0 && <div className="small muted wf-selector-empty">No matching workflows or starters.</div>}
					</div>
				</div>
			)}
		</div>
	);
}
