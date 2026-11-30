"use client";

import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  addTransitionType,
  startTransition,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  ViewTransition,
} from "react";
import { Button } from "@/components/ui/button";
import { TimezoneCombobox } from "@/components/timezone-combobox";
import {
  addMonths,
  compareMonths,
  formatDateKey,
  formatMonth,
  formatTime,
  monthRangeInZone,
  placeInCalendar,
  type YearMonth,
} from "@/lib/scheduling/calendar";
import type { Slot } from "@/lib/scheduling/generate-slots";
import { groupSlotsByDate } from "@/lib/scheduling/group-slots";
import type { Interval } from "@/lib/scheduling/intervals";
import { dateKeyInZone, type DateKey } from "@/lib/scheduling/time";
import { ownerKey, ownerOf, shortName } from "@/lib/booking-owner";
import { tooManyAttempts } from "@/lib/rate-limit-text";
import { cn } from "@/lib/utils";
import { AssistantBox } from "./assistant-box";
import { DaylightBand } from "./daylight-band";
import { FactsPanel, type EventInfo } from "./facts-panel";
import { MonthCalendar } from "./month-calendar";
import { useHour12 } from "@/components/daylight/preferences";
import {
  Confirmation,
  EMPTY_DETAILS,
  GuestForm,
  RescheduleConfirm,
  type Booked,
  type BookingQuestions,
  type GuestDraft,
  type GuestFormHandle,
} from "./steps";
import { TimeList } from "./time-list";

export type { EventInfo } from "./facts-panel";

/**
 * Day 25: the host's Move page uses the same widget. Instead of the guest's
 * token it passes the booking id (the slots API checks the session for it),
 * the guest's name for the wording, and the move action itself, so this public
 * widget never imports dashboard code.
 */
export type HostMove = {
  bookingId: string;
  guestName: string;
  move: (startsAt: string) => Promise<
    | { ok: true }
    | {
        ok: false;
        error: "invalid" | "not_found" | "not_changeable" | "slot_unavailable" | "calendar_unavailable";
      }
  >;
};

/** Who is moving it: the guest (their manage token) or the host (Day 25). */
export type Mover = { token: string } | { host: HostMove };

type Reschedule = Mover & {
  currentStartsAt: string;
  currentEndsAt: string;
  /** "Keep the current time": leave reschedule mode. */
  onExit?: () => void;
  /** After a successful move, e.g. to refresh the server-rendered details. */
  onMoved?: () => void;
};

type Props = {
  event: EventInfo;
  /** The host's booking questions (not needed when rescheduling: answers are kept). */
  questions?: BookingQuestions;
  /** Reschedule mode (guest manage page): pick a new time for an existing booking. */
  reschedule?: Reschedule;
  /** "embedded" drops the facts panel, for pages that show their own. */
  layout?: "full" | "embedded";
  /** Show the booking assistant (Day 20): only when the server has an AI key, and never when rescheduling. */
  assistant?: boolean;
  /** After a new booking is made (not a move). Day 27: the embed tells the site around it. */
  onBooked?: (booked: Booked) => void;
};

const noSubscription = () => () => {};
const browserTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * TanStack Query is used only here: the one place the browser fetches data
 * itself (slots and the host's working windows for whichever month and
 * timezone the guest is looking at). Created per widget, not app-wide.
 */
export function BookingWidget(props: Props) {
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, refetchOnWindowFocus: true } } }),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <Booking {...props} />
    </QueryClientProvider>
  );
}

function Booking(props: Props) {
  // The guest's timezone exists only in the browser: null during server render
  // and hydration (a skeleton shows), then the real value. No hydration mismatch.
  const detected = useSyncExternalStore(noSubscription, browserTimeZone, () => null);
  const [chosen, setChosen] = useState<string | null>(null);
  const timeZone = chosen ?? detected;

  if (!timeZone) return <Shell layout={props.layout} aside={null} stage="pick" main={<Skeleton />} />;
  return <Scheduler {...props} timeZone={timeZone} onTimeZoneChange={setChosen} />;
}

/** Facts panel on the left (full layout), the working area on the right. */
type Stage = "pick" | "details" | "done";
type Direction = "step-forward" | "step-back";
const STEP_MOTION = { "step-forward": "step-forward", "step-back": "step-back", default: "none" };

/**
 * Moves between steps (pick a time → your details → booked) as a transition
 * tagged with a direction, so the content slides forward or back. Plain
 * setState wouldn't animate: <ViewTransition> only runs for transitions.
 */
function go(direction: Direction, update: () => void) {
  startTransition(() => {
    addTransitionType(direction);
    update();
  });
}

function Shell({
  layout = "full",
  aside,
  main,
  stage,
}: {
  layout?: Props["layout"];
  aside: React.ReactNode;
  main: React.ReactNode;
  stage: Stage;
}) {
  // Keyed by stage: a new key is a new element, so the old step exits and the new one enters.
  main = (
    <ViewTransition key={stage} enter={STEP_MOTION} exit={STEP_MOTION} default="none">
      <div>{main}</div>
    </ViewTransition>
  );
  if (layout === "embedded") return <div className="p-6 md:p-8">{main}</div>;
  return (
    <div className="bg-card grid w-full max-w-6xl overflow-hidden rounded-2xl border shadow-[0_1px_2px_rgb(24_33_58/0.05),0_12px_40px_rgb(24_33_58/0.07)] md:grid-cols-[minmax(0,300px)_minmax(0,1fr)]">
      {aside ?? <div className="hidden border-r md:block" />}
      <div className="min-w-0 p-6 md:p-8">{main}</div>
    </div>
  );
}

type CalendarData = { slots: Slot[]; windows: Interval[] };

/** The slots API said 429: retrying straight away would only extend the wait. */
class RateLimitedError extends Error {
  constructor(readonly retryAfterSeconds: number) {
    super("Slots request rate limited");
  }
}

/** The slots API's proof that the booking being moved may free its own time: its token, or the host's id. */
const moverParam = (r?: Mover): [string, string] | null =>
  !r ? null : "token" in r ? ["reschedule", r.token] : ["move", r.host.bookingId];

/** One cache entry per month (as the guest sees it), timezone and booking being moved. */
const calendarKey = (event: EventInfo, from: Date, to: Date, mover?: Mover) => [
  "calendar",
  ownerKey(ownerOf(event)),
  event.slug,
  from.toISOString(),
  to.toISOString(),
  moverParam(mover)?.join("=") ?? null,
];

const TAKEN = "Someone just booked that time. Pick another one.";

/** How many months the page moves ahead by itself when the current one has no free times left. */
const AUTO_AHEAD = 1;

async function fetchCalendar(event: EventInfo, from: Date, to: Date, mover?: Mover): Promise<CalendarData> {
  const owner = ownerOf(event);
  const params = new URLSearchParams({
    // ?username=… or, Day 29, ?team=…
    ...(owner.team !== undefined ? { team: owner.team } : { username: owner.username }),
    slug: event.slug,
    from: from.toISOString(),
    to: to.toISOString(),
  });
  const proof = moverParam(mover);
  if (proof) params.set(...proof);
  const res = await fetch(`/api/slots?${params}`);
  if (res.status === 429) throw new RateLimitedError(Number(res.headers.get("Retry-After")) || 60);
  if (!res.ok) throw new Error(`Slots request failed: ${res.status}`);
  const body = (await res.json()) as {
    slots: { start: string; end: string }[];
    windows: { start: string; end: string }[];
  };
  const toInterval = (i: { start: string; end: string }) => ({
    start: new Date(i.start),
    end: new Date(i.end),
  });
  return { slots: body.slots.map(toInterval), windows: body.windows.map(toInterval) };
}

function Scheduler({
  event,
  questions,
  reschedule,
  layout,
  assistant,
  onBooked,
  timeZone,
  onTimeZoneChange,
}: Props & { timeZone: string; onTimeZoneChange: (tz: string) => void }) {
  const queryClient = useQueryClient();
  const [hour12, setHour12] = useHour12();
  const [now] = useState(() => new Date());
  const today = dateKeyInZone(now, timeZone);
  const thisMonth: YearMonth = { year: Number(today.slice(0, 4)), month: Number(today.slice(5, 7)) };

  const [month, setMonth] = useState<YearMonth | null>(null);
  /**
   * Months the page moved ahead by itself, before the guest chose one (Day 33 follow-up): on the last
   * evening of a month the rest of it has no free times, and the page opened on an empty month with
   * "Try the next month". Now it opens the next month instead (at most AUTO_AHEAD months).
   */
  const [ahead, setAhead] = useState(0);
  const visible = month ?? addMonths(thisMonth, ahead);
  const [selectedDate, setSelectedDate] = useState<DateKey | null>(null);
  const [selectedSlot, setSelectedSlot] = useState<Slot | null>(null);
  const [step, setStep] = useState<"pick" | "details">("pick");
  const [booked, setBooked] = useState<Booked | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [draft, setDraft] = useState<GuestDraft>(EMPTY_DETAILS);
  // Starts as the server rendered them; replaced if the host changes them mid-booking.
  const [bookingQuestions, setBookingQuestions] = useState<BookingQuestions>(
    () => questions ?? { questions: [] },
  );
  const [formNotice, setFormNotice] = useState<string | null>(null);
  // True right after coming back from the details step, so the list puts focus on the chosen time.
  const [returned, setReturned] = useState(false);
  // A time picked from the assistant's suggestions, waiting for the grid to show it so it can take focus.
  const [focusSlot, setFocusSlot] = useState<Slot | null>(null);
  // Reads what the guest has typed in the details form, so leaving it for another time keeps it.
  const guestForm = useRef<GuestFormHandle>(null);
  // Counts the guest's picks: a late "is it still free?" answer for an older pick is ignored.
  const picks = useRef(0);

  // The month as the GUEST sees it, turned into UTC instants for the API.
  const { from, to } = monthRangeInZone(visible, timeZone);
  const calendar = useQuery({
    queryKey: calendarKey(event, from, to, reschedule),
    queryFn: () => fetchCalendar(event, from, to, reschedule),
    // TanStack retries 3 times by default; on a 429 that only spends more of the limit.
    retry: (failures, error) => !(error instanceof RateLimitedError) && failures < 3,
  });

  // Adjusted during render, not in an effect (React's "adjusting state when a prop changes"): the empty
  // month is never painted. Stops once the guest picks a month (`month`), and after AUTO_AHEAD months.
  if (month === null && ahead < AUTO_AHEAD && calendar.isSuccess && calendar.data.slots.length === 0) {
    setAhead(ahead + 1);
  }

  const byDate = useMemo(
    () => groupSlotsByDate(calendar.data?.slots ?? [], timeZone),
    [calendar.data, timeZone],
  );
  // Default to the first day with free times, so the guest sees options straight away.
  const firstAvailable = [...byDate.keys()].sort()[0] ?? null;
  const activeDate = selectedDate && byDate.has(selectedDate) ? selectedDate : firstAvailable;

  const aside =
    layout === "embedded" ? null : <FactsPanel event={event} timeZone={timeZone} hour12={hour12} />;
  /** What's typed in the details form right now, when it's open (picking another day or time keeps it). */
  const typedDetails = () => (step === "details" ? guestForm.current?.draft() : undefined);

  /**
   * A suggestion from the assistant (Day 20): select that time in the grid,
   * on its own day and month, on the clock it was found on (the guest may
   * have named a city). It doesn't go to the form: the guest sees the time in
   * context and presses Continue. Then a fresh read of that month: the
   * suggestion may be minutes old, and the grid's copy up to 30 seconds old.
   */
  const pickSuggestion = (slot: Slot, inZone: string) => {
    const pick = ++picks.current;
    const typed = typedDetails();
    const place = placeInCalendar(slot.start, inZone);
    const select = () => {
      if (inZone !== timeZone) onTimeZoneChange(inZone);
      if (typed) setDraft(typed);
      setFormNotice(null);
      setNotice(null);
      setMonth(place.month);
      setSelectedDate(place.date);
      setSelectedSlot(slot);
      setStep("pick");
      setReturned(false);
      setFocusSlot(slot);
    };
    if (step === "details") go("step-back", select);
    else select();

    const range = monthRangeInZone(place.month, inZone);
    void queryClient
      .fetchQuery({
        queryKey: calendarKey(event, range.from, range.to, reschedule),
        queryFn: () => fetchCalendar(event, range.from, range.to, reschedule),
        staleTime: 0,
      })
      .then((fresh) => {
        if (pick !== picks.current) return; // the guest has picked something else since
        if (!fresh.slots.some((s) => s.start.getTime() === slot.start.getTime())) {
          setSelectedSlot(null);
          setFocusSlot(null);
          setNotice(TAKEN);
        }
      })
      // The grid shows its own "Couldn't load times"; the booking itself re-checks anyway.
      .catch(() => {});
  };

  const slotGone = (typed?: GuestDraft) =>
    go("step-back", () => {
      if (typed) setDraft(typed);
      setFormNotice(null);
      setStep("pick");
      setSelectedSlot(null);
      setReturned(true);
      setNotice(typed ? "Someone just booked that time. Pick another one: your details are kept." : TAKEN);
    });
  const backToTimes = (typed?: GuestDraft) =>
    go("step-back", () => {
      if (typed) setDraft(typed);
      setFormNotice(null);
      setStep("pick");
      setReturned(true);
    });

  if (booked) {
    return (
      <Shell
        layout={layout}
        aside={aside}
        stage="done"
        main={
          <Confirmation
            heading={
              reschedule && "host" in reschedule
                ? "Meeting moved"
                : reschedule
                  ? "Your meeting has moved"
                  : booked.host
                    ? `You're booked with ${booked.host.name}` // Day 31: round-robin names who they got
                    : `You're booked with ${shortName(event)}`
            }
            note={
              reschedule && "host" in reschedule
                ? `${reschedule.host.guestName} gets an email from MeetReady with the new time.`
                : booked.host && event.team
                  ? `${event.team.name} shares these meetings fairly between its hosts.`
                  : undefined
            }
            booked={booked}
            timeZone={timeZone}
            hour12={hour12}
            hostName={booked.host ? booked.host.name.split(" ")[0]! : shortName(event)}
            hostTimeZone={booked.host?.timeZone ?? event.hostTimeZone}
            locationLabel={event.locationLabel}
          />
        }
      />
    );
  }

  const daySlots = activeDate ? (byDate.get(activeDate) ?? []) : [];
  // The slot being booked, or null while picking. On phones the details step
  // still replaces everything else (there's no room for both side by side).
  const inDetails = step === "details" ? selectedSlot : null;
  const phoneHidden = inDetails ? "max-lg:hidden" : undefined;
  return (
    <Shell
      layout={layout}
      aside={aside}
      stage="pick"
      main={
        // @container: the calendar and the times sit side by side only when THIS area is wide enough,
        // not the window. On the guest's booking page (embedded beside the booking details) the area is
        // narrow even on a wide screen, and the times were squeezed into one long column.
        <div className="@container flex flex-col gap-6">
          {reschedule && (
            <div className="text-muted-foreground flex flex-wrap items-baseline gap-x-3 text-sm">
              <p>
                Moving your meeting{"host" in reschedule ? ` with ${reschedule.host.guestName}` : ""} from{" "}
                {formatDateKey(dateKeyInZone(new Date(reschedule.currentStartsAt), timeZone))},{" "}
                {formatTime(new Date(reschedule.currentStartsAt), timeZone, hour12)}.
              </p>
              {reschedule.onExit && (
                <Button variant="link" size="sm" className="h-auto px-0" onClick={reschedule.onExit}>
                  Keep the current time
                </Button>
              )}
            </div>
          )}

          {assistant && !reschedule && (
            <div className={phoneHidden}>
              <AssistantBox
                owner={ownerOf(event)}
                slug={event.slug}
                hostName={event.hostName}
                team={event.team !== undefined}
                timeZone={timeZone}
                hour12={hour12}
                selected={selectedSlot}
                onPick={pickSuggestion}
              />
            </div>
          )}

          <div className={phoneHidden}>
            {activeDate && calendar.data ? (
              <DaylightBand
                windows={calendar.data.windows}
                day={activeDate}
                timeZone={timeZone}
                hostTimeZone={event.hostTimeZone}
                hostName={event.hostName}
                hostShortName={shortName(event)}
                // A team's words only with several hosts: one host (a round-robin meeting being moved) is a person.
                teamZones={
                  event.team && event.team.hosts.length > 1
                    ? event.team.hosts.map((h) => h.timeZone)
                    : undefined
                }
                teamMode={event.team?.kind === "round_robin" ? "any" : "all"}
                hour12={hour12}
              />
            ) : (
              <div aria-hidden className="bg-muted h-[7.5rem] animate-pulse rounded-xl" />
            )}
          </div>

          {notice && (
            <p
              role="alert"
              className="border-destructive/30 bg-destructive/5 rounded-lg border px-3 py-2 text-sm"
            >
              {notice}
            </p>
          )}

          <div className="grid gap-8 @min-[42rem]:grid-cols-[minmax(0,330px)_minmax(0,1fr)]">
            <div className={phoneHidden}>
              <MonthCalendar
                month={visible}
                today={today}
                canGoBack={compareMonths(visible, thisMonth) > 0}
                onMonthChange={(m) => {
                  picks.current++;
                  const typed = typedDetails();
                  const changeMonth = () => {
                    if (typed) setDraft(typed);
                    setMonth(m);
                    setSelectedDate(null);
                    setSelectedSlot(null);
                    setStep("pick");
                  };
                  // The same as picking a day: leaving the form for another month keeps what was typed
                  // (Day 31 story 5: the Day 20 fix covered days, not months, and a month change dropped it).
                  if (step === "details") go("step-back", changeMonth);
                  else changeMonth();
                }}
                availableDates={byDate}
                activeDate={activeDate}
                onSelect={(d) => {
                  picks.current++;
                  const typed = typedDetails();
                  const pickDay = () => {
                    if (typed) setDraft(typed);
                    setSelectedDate(d);
                    setSelectedSlot(null);
                    setNotice(null);
                    setStep("pick");
                  };
                  // Picking another day while filling in details slides back to that day's times,
                  // keeping what was typed (Day 20 fix: it used to be dropped).
                  if (step === "details") go("step-back", pickDay);
                  else pickDay();
                }}
                loading={calendar.isPending}
              />
            </div>

            {/*
             * The details form takes the place of the times, in the same column:
             * the band, the calendar and the event facts stay in view. Keyed by
             * step so it slides in (and back out) as a transition.
             */}
            <ViewTransition
              key={inDetails ? "details" : "pick"}
              enter={STEP_MOTION}
              exit={STEP_MOTION}
              default="none"
            >
              {inDetails ? (
                <div className="min-w-0">
                  {reschedule ? (
                    <RescheduleConfirm
                      slot={inDetails}
                      timeZone={timeZone}
                      hour12={hour12}
                      mover={reschedule}
                      currentStartsAt={reschedule.currentStartsAt}
                      currentEndsAt={reschedule.currentEndsAt}
                      onBack={backToTimes}
                      onMoved={(b) => {
                        go("step-forward", () => setBooked(b));
                        reschedule.onMoved?.();
                      }}
                      onSlotGone={slotGone}
                      onNotChangeable={() => {
                        setStep("pick");
                        setNotice(
                          "This booking can't be changed any more (cancelled or already started). Reload the page.",
                        );
                      }}
                    />
                  ) : (
                    <GuestForm
                      // A new version of the questions mounts a fresh form (schema and defaults rebuilt).
                      key={bookingQuestions.questionsVersion ?? "questions"}
                      ref={guestForm}
                      slot={inDetails}
                      timeZone={timeZone}
                      hour12={hour12}
                      owner={ownerOf(event)}
                      slug={event.slug}
                      onBack={backToTimes}
                      draft={draft}
                      questions={bookingQuestions}
                      notice={formNotice}
                      onBooked={(b) => {
                        go("step-forward", () => setBooked(b));
                        onBooked?.(b);
                      }}
                      onSlotGone={slotGone}
                      onQuestionsChanged={(current, typed) => {
                        setDraft(typed);
                        setBookingQuestions(current);
                        setFormNotice(
                          `${shortName(event)} just changed these questions. Check your answers and confirm again: what still fits is kept.`,
                        );
                      }}
                    />
                  )}
                </div>
              ) : (
                <div className="flex min-w-0 flex-col gap-2">
                  <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                    {/* Short ("Tue 17 Nov"): the long date wrapped onto four lines beside the toggle in the
                        narrow column. The calendar right beside it already shows the month and year. */}
                    <h3 className="text-lg font-semibold whitespace-nowrap">
                      {activeDate ? formatDateKey(activeDate, "short") : formatMonth(visible)}
                    </h3>
                    <HourToggle hour12={hour12} onChange={setHour12} />
                  </div>
                  {calendar.isError ? (
                    <div className="text-sm">
                      <p className="text-destructive">
                        {calendar.error instanceof RateLimitedError
                          ? tooManyAttempts(calendar.error.retryAfterSeconds)
                          : "Couldn't load times."}
                      </p>
                      <Button variant="link" className="px-0" onClick={() => calendar.refetch()}>
                        Try again
                      </Button>
                    </div>
                  ) : calendar.isPending ? (
                    <div className="bg-muted h-60 animate-pulse rounded-lg" />
                  ) : activeDate ? (
                    <TimeList
                      label={`Times on ${formatDateKey(activeDate)}`}
                      slots={daySlots}
                      timeZone={timeZone}
                      hostTimeZone={event.hostTimeZone}
                      hour12={hour12}
                      selected={selectedSlot}
                      onSelect={(slot) => {
                        picks.current++;
                        setSelectedSlot(slot);
                        setReturned(false);
                        setFocusSlot(null);
                      }}
                      focusOnMount={returned}
                      focusSlot={focusSlot}
                      onFocused={() => setFocusSlot(null)}
                      onContinue={(slot) =>
                        go("step-forward", () => {
                          setSelectedSlot(slot);
                          setStep("details");
                        })
                      }
                    />
                  ) : (
                    <p className="text-muted-foreground">
                      No free times in {formatMonth(visible)}. Try the next month.
                    </p>
                  )}
                </div>
              )}
            </ViewTransition>
          </div>

          {/*
           * Named so it glides to its new position when the column above changes
           * height (times <-> form). Without a name it's part of the page
           * snapshot, which cross-fades: for a moment the old copy sits on top
           * of the incoming list.
           */}
          <div className={phoneHidden} style={{ viewTransitionName: "booking-display-options" }}>
            <DisplayOptions timeZone={timeZone} onTimeZoneChange={onTimeZoneChange} />
          </div>
        </div>
      }
    />
  );
}

function DisplayOptions({
  timeZone,
  onTimeZoneChange,
}: {
  timeZone: string;
  onTimeZoneChange: (tz: string) => void;
}) {
  const detected = useSyncExternalStore(
    () => () => {},
    () => Intl.DateTimeFormat().resolvedOptions().timeZone,
    () => null,
  );
  return (
    <div className="flex flex-wrap items-end gap-4 border-t pt-5">
      <TimezoneCombobox
        label="Times shown in"
        value={timeZone}
        onChange={onTimeZoneChange}
        detected={detected}
        id="guest-timezone"
        className="max-w-xs flex-1"
      />
    </div>
  );
}

function Skeleton() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true">
      <div className="bg-muted h-[7.5rem] animate-pulse rounded-xl" />
      <div className="bg-muted h-72 animate-pulse rounded-lg" />
    </div>
  );
}

/**
 * Beside the date, where the times are read: a 24-hour reader looks for it
 * there, not in the page footer. The default already follows the browser.
 */
function HourToggle({ hour12, onChange }: { hour12: boolean; onChange: (v: boolean) => void }) {
  return (
    <div role="radiogroup" aria-label="Clock format" className="flex shrink-0 rounded-lg border p-0.5">
      {[true, false].map((value) => (
        <button
          key={String(value)}
          type="button"
          role="radio"
          aria-checked={hour12 === value}
          onClick={() => onChange(value)}
          className={cn(
            "focus-visible:ring-ring/50 rounded-md px-3 py-1.5 text-sm font-medium outline-none focus-visible:ring-[3px]",
            hour12 === value
              ? "bg-primary text-primary-foreground"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {value ? "12h" : "24h"}
        </button>
      ))}
    </div>
  );
}
