import type { WebSessionState } from "#lib/wire/protocol";

type GoalModeState = WebSessionState["goalModeState"];
type GoalPayload = NonNullable<GoalModeState>["goal"];

/** Goal mirror: the full server goal-mode state (the badge and dialog read `goalModeState.goal`). */
export interface GoalState {
	goalModeState: GoalModeState;
	/**
	 * A `/guided-goal` interview is asking its questions: the next replies are answers,
	 * not continue shortcuts. Cleared when goal mode exists, the agent calls a tool, or
	 * the session changes (the SDK's interactive host clears its flag the same way).
	 */
	guidedGoalInterview: boolean;
}

/** A `goal_updated` reduction; it omits the interview flag when the frame cannot settle it. */
export interface GoalUpdate extends Pick<GoalState, "goalModeState"> {
	guidedGoalInterview?: boolean;
}

export function createGoalState(): GoalState {
	return { goalModeState: undefined, guidedGoalInterview: false };
}

/** The goal_updated frame: the full goal-mode state when the server sends it, plus the bare goal payload. */
export interface GoalUpdatedEvent {
	goal?: GoalPayload | null;
	state?: GoalModeState;
}

/**
 * Pure reduction for goal_updated. The full state wins when present; otherwise
 * a minimal active state is derived from the goal payload.
 */
export function applyGoalUpdated(event: GoalUpdatedEvent): GoalUpdate {
	const goalModeState: GoalModeState =
		event.state ?? (event.goal ? { enabled: true, mode: "active", goal: event.goal } : undefined);
	// A published goal state ends the interview; a bare payload update leaves it alone.
	return event.state ? { goalModeState, guidedGoalInterview: false } : { goalModeState };
}
