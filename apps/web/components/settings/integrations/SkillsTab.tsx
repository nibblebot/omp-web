import { createEffect, For, on, onMount, Show, type Component } from "solid-js";
import type { ManagedSkillSummary } from "#lib/wire/protocol";
import {
	extensionBusy,
	extensionsLearnedFocus,
	extensionsQuery,
	extensionsSelected,
	forgetLearnedSkill,
	managedSkills,
	managedSkillsError,
	managedSkillsLoading,
	managedSkillsRoot,
	refreshManagedSkills,
	refreshSkills,
	selectedSkill,
	selectExtension,
	setSkillEnabled,
	skills,
	skillsError,
	skillsLoading,
	skillWarnings,
	visibleManagedSkills,
	visibleSkills,
} from "../../../store/integrations";
import { ExtensionRow } from "./ExtensionRow";
import { ExtensionsLayout } from "./ExtensionsLayout";
import { SkillDetailPanel } from "./SkillDetailPanel";

/** What the learned row says under the description: when it was written, by what, and where. */
function learnedOrigin(skill: ManagedSkillSummary): string {
	const provenance = skill.provenance;
	if (!provenance) return "No provenance recorded.";
	const details = [`Updated ${provenance.updated.slice(0, 10)} via ${provenance.generator}`];
	if (provenance.created) details.push(`created ${provenance.created.slice(0, 10)}`);
	details.push(
		`${provenance.sessions.length} ${provenance.sessions.length === 1 ? "session" : "sessions"}`,
	);
	const project = provenance.projects.at(-1);
	if (project) details.push(project);
	return details.join(" · ");
}

/** The skills the agent can load, searchable, with a switch per row and the selected one's instructions beside the list. */
export const SkillsTab: Component = () => {
	let learnedSection!: HTMLElement;
	onMount(() => {
		refreshSkills();
		refreshManagedSkills();
	});
	// `/skills forget <name>` opens the tab before the listing arrives: reveal the row once it does.
	createEffect(
		on([extensionsLearnedFocus, managedSkills], ([name]) => {
			if (!name) return;
			queueMicrotask(() => {
				const rows = learnedSection?.querySelectorAll<HTMLElement>("[data-learned-name]");
				Array.from(rows ?? [])
					.find((row) => row.dataset.learnedName === name)
					?.scrollIntoView({ block: "nearest" });
			});
		}),
	);

	return (
		<ExtensionsLayout
			search="Search skills"
			list={
				<>
					<Show when={extensionsQuery().trim() === "" || visibleManagedSkills().length > 0}>
						<section class="learned-skills" aria-label="Learned skills" ref={learnedSection}>
							<header class="learned-head">
								<h3 class="learned-title">Learned skills</h3>
								<span class="learned-count">{managedSkills().length}</span>
							</header>
							<p class="integrations-hint">
								Auto-learn writes these skills to{" "}
								<code class="integrations-target">
									{managedSkillsRoot() || "the managed skills folder"}
								</code>
								. Forgetting one deletes its folder.
							</p>
							<Show when={managedSkillsError()}>
								{(message) => (
									<div class="msg-notice" role="alert">
										{message()}
									</div>
								)}
							</Show>
							<Show when={managedSkillsLoading() && managedSkills().length === 0}>
								<div class="tool-collapsed-note">Loading learned skills…</div>
							</Show>
							<Show when={visibleManagedSkills().length > 0}>
								<ul class="learned-list" aria-label="Learned skill list">
									<For each={visibleManagedSkills()}>
										{(skill) => (
											<li
												class="learned-row"
												classList={{
													"learned-row-focus": extensionsLearnedFocus() === skill.name,
												}}
												data-learned-name={skill.name}
											>
												<div class="learned-row-main">
													<span class="learned-row-name">{skill.name}</span>
													<p class="learned-row-description">
														{skill.description || "No description."}
													</p>
													<p class="learned-row-origin">{learnedOrigin(skill)}</p>
												</div>
												<button
													type="button"
													class="settings-control-btn extensions-forget"
													aria-label={`Forget ${skill.name}`}
													disabled={extensionBusy("skill", skill.name)}
													onClick={() => forgetLearnedSkill(skill.name)}
												>
													Forget
												</button>
											</li>
										)}
									</For>
								</ul>
							</Show>
							<Show
								when={
									!managedSkillsLoading() && !managedSkillsError() && managedSkills().length === 0
								}
							>
								<div class="tool-collapsed-note">
									No learned skills yet. They appear here when auto-learn creates one.
								</div>
							</Show>
							<Show
								when={
									extensionsQuery().trim() !== "" &&
									managedSkills().length > 0 &&
									visibleManagedSkills().length === 0
								}
							>
								<div class="tool-collapsed-note">No learned skills match the search.</div>
							</Show>
						</section>
					</Show>
					<Show when={skillsError()}>
						{(msg) => (
							<div class="msg-notice" role="alert">
								{msg()}
							</div>
						)}
					</Show>
					<For each={skillWarnings()}>{(warning) => <div class="msg-notice">{warning}</div>}</For>
					<Show when={skillsLoading() && skills().length === 0}>
						<div class="tool-collapsed-note">Loading skills…</div>
					</Show>
					<Show when={visibleSkills().length > 0}>
						<ul class="extensions-list" aria-label="Skills">
							<For each={visibleSkills()}>
								{(skill) => (
									<ExtensionRow
										name={skill.name}
										source={skill.source}
										badge={
											skill.hidden
												? skill.hiddenByExtension
													? "hidden by extension"
													: "hidden"
												: undefined
										}
										enabled={skill.enabled}
										selected={
											extensionsSelected()?.kind === "skill" &&
											extensionsSelected()?.name === skill.name
										}
										busy={extensionBusy("skill", skill.name)}
										onSelect={() => selectExtension({ kind: "skill", name: skill.name })}
										onToggle={(enabled) => setSkillEnabled(skill.name, enabled)}
									/>
								)}
							</For>
						</ul>
					</Show>
					<Show when={!skillsLoading() && skills().length === 0}>
						<div class="tool-collapsed-note">
							No skills found in the skill folders the agent scans. Install skills from a terminal
							with <code>omp skill install &lt;spec&gt;</code>.
						</div>
					</Show>
					<Show
						when={
							skills().length > 0 &&
							visibleSkills().length === 0 &&
							visibleManagedSkills().length === 0
						}
					>
						<div class="tool-collapsed-note">Nothing matches the search.</div>
					</Show>
				</>
			}
			detail={
				<Show
					when={selectedSkill()}
					fallback={<div class="tool-collapsed-note">Select a skill to see its details.</div>}
				>
					{(skill) => <SkillDetailPanel skill={skill()} />}
				</Show>
			}
		/>
	);
};
