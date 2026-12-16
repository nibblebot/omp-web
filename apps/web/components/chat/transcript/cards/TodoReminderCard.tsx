import { For, Show, type Component } from "solid-js";
import { Dynamic } from "solid-js/web";
import { toolActivityHidden } from "../../../../chat/display-prefs";
import type { TodoReminderItem } from "../../../../state";
import { todoIcon } from "../../../activities/todo-icons";
import { Card } from "../../../ui/Card";
import { WarningIcon } from "../../../ui/icons";
import { PresentedCard } from "./PresentedCard";

/**
 * The session reminded the agent of its open todos when it stopped (`todo_reminder`), like the
 * TUI's `TodoReminder`: a warning card `N incomplete todos - reminder a/m` listing each todo with
 * its status. An extension presenter may draw it as one compact row (a plan tracker relabels it)
 * or hide it (`PresentedCard`). Tool activity, as in the TUI: hidden tool activity hides it. Live
 * only: a history load drops it.
 */
export const TodoReminderCard: Component<{ item: TodoReminderItem }> = (props) => {
	const count = () => props.item.todos.length;
	const header = () =>
		`${count()} incomplete ${count() === 1 ? "todo" : "todos"} - reminder ${props.item.attempt}/${props.item.maxAttempts}`;
	return (
		<Show when={!toolActivityHidden()}>
			<PresentedCard item={props.item}>
				<Card
					class="todo-reminder-card"
					header={
						<>
							<WarningIcon class="todo-reminder-icon" />
							<span class="todo-reminder-title">{header()}</span>
						</>
					}
				>
					<div class="todo-body">
						<For each={props.item.todos}>
							{(todo) => (
								<div class="todo-item" data-status={todo.status}>
									<span class="todo-glyph" title={todo.status.replaceAll("_", " ")}>
										<Dynamic component={todoIcon(todo.status)} />
									</span>
									<span class="todo-text">{todo.content}</span>
									<span class="visually-hidden">({todo.status.replaceAll("_", " ")})</span>
								</div>
							)}
						</For>
					</div>
				</Card>
			</PresentedCard>
		</Show>
	);
};
