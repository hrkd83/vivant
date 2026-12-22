import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { VoiceState } from './voiceTransport'
import silver from './hayato.png'
import suit from './hayato.svg'

const useSilver = import.meta.env.VITE_HAYATO_STYLE === 'silver'
const alt = useSilver ? '機械の隼をモチーフにしたAIハヤト' : '青いスーツ姿のAIハヤト'

export function HayatoPortrait({ decorative = false }: { decorative?: boolean }) {
  // The SVG has a face-only view for small portraits.
  return <img src={useSilver ? silver : suit + '#portrait'} alt={decorative ? '' : alt} />
}

type Meters = Pick<VoiceState, 'mode' | 'inputLevel' | 'level'>
type Activity = { voice?: Meters; sending?: boolean; reply?: number }

export function HayatoAvatar({ voice, sending, reply }: Activity) {
  const picture = useRef<HTMLImageElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const activity = useRef({ input: 0, output: 0, sending: false, reply: 0 })
  const [ready, setReady] = useState(false)
  const [failed, setFailed] = useState(false)
  const [reduced, setReduced] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
  const introduced = useRef(reduced)
  const [poster, setPoster] = useState(reduced)

  // The call and text composer update just the signals. Keep the same animation
  // clock through changes of speaker, interruptions, and the end of a session.
  useLayoutEffect(() => {
    activity.current = {
      input: voice?.mode ? (voice.inputLevel ?? 0) : 0,
      output: voice?.mode ? voice.level : 0,
      sending: !!sending,
      reply: reply ?? 0,
    }
  }, [voice?.mode, voice?.inputLevel, voice?.level, sending, reply])

  useEffect(() => {
    const media = matchMedia('(prefers-reduced-motion: reduce)')
    const change = () => {
      if (media.matches) introduced.current = true
      setReady(false)
      setReduced(media.matches)
    }
    media.addEventListener('change', change)
    change()
    return () => media.removeEventListener('change', change)
  }, [])

  useEffect(() => {
    const target = canvas.current
    const image = picture.current
    if (reduced || failed || !target || !image) return
    const controller = new AbortController()
    const { signal } = controller
    // Never flash a fully formed portrait before the particles. A slow renderer
    // can still hand over from the static image, with no second entrance.
    const patience = window.setTimeout(() => {
      introduced.current = true
      setPoster(true)
    }, 1500)
    signal.addEventListener('abort', () => clearTimeout(patience), { once: true })
    const fail = () => {
      if (signal.aborted) return
      controller.abort()
      setFailed(true)
    }
    void Promise.all([import('./hayatoArt'), image.decode()])
      .then(([{ startArt }]) => {
        if (!signal.aborted)
          return startArt(
            target,
            image,
            signal,
            () => activity.current,
            () => {
              clearTimeout(patience)
              introduced.current = true
              setReady(true)
            },
            fail,
            !introduced.current,
          )
      })
      .catch(fail)
    return () => controller.abort()
  }, [reduced, failed])

  return (
    <>
      <img
        ref={picture}
        className={useSilver ? 'hayato-silver' : 'hayato-suit'}
        data-poster={poster || reduced || failed}
        src={useSilver ? silver : suit}
        alt={alt}
      />
      {!reduced && !failed && <canvas ref={canvas} data-ready={ready} aria-hidden="true" />}
    </>
  )
}
