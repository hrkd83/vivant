// Stop polling even if an unattended tab stays in the foreground. Keep voice
// and in-flight work alive with read-only requests, never a model invocation.
export const idleAfter = 60_000
export const heartbeat = 30_000
export type Activity = 'active' | 'idle' | 'hidden'

export function dashboardInterval(activity: Activity, processing: boolean, observing: boolean) {
  if (activity !== 'active') return processing ? heartbeat : 0
  return observing ? 750 : 4000
}

export function memoryInterval(
  awake: boolean,
  chatting: boolean,
  designing: boolean,
  summarizing: boolean,
  failed: boolean,
) {
  if (!awake) return (designing || summarizing) && !failed ? heartbeat : 0
  if (failed) return 8500
  return chatting || designing ? 650 : summarizing ? 1800 : 8500
}

export function watchActivity(change: (activity: Activity) => void) {
  let until = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  function expire() {
    const left = until - Date.now()
    if (left > 0) timer = setTimeout(expire, left)
    else {
      timer = undefined
      change(document.hidden ? 'hidden' : 'idle')
    }
  }
  function wake() {
    if (document.hidden) return
    until = Date.now() + idleAfter
    if (timer === undefined) {
      change('active')
      timer = setTimeout(expire, idleAfter)
    }
  }
  function visibility() {
    if (!document.hidden) return wake()
    clearTimeout(timer)
    timer = undefined
    change('hidden')
  }
  const events = [
    'focus',
    'pageshow',
    'hashchange',
    'keydown',
    'pointerdown',
    'pointermove',
    'wheel',
    'input',
  ]
  for (const event of events) window.addEventListener(event, wake, { passive: true })
  document.addEventListener('visibilitychange', visibility)
  visibility()
  return () => {
    clearTimeout(timer)
    document.removeEventListener('visibilitychange', visibility)
    for (const event of events) window.removeEventListener(event, wake)
  }
}
