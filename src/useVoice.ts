import { useCallback, useEffect, useRef, useState } from 'react'
import type { VoiceMemoryOptions } from './voiceMemory.ts'
import { createVoiceSession, type VoiceMode, type VoiceState } from './voiceTransport.ts'

type VoiceSession = ReturnType<typeof createVoiceSession>

const idle: VoiceState = {
  mode: null,
  status: '待機中',
  heard: '',
  said: '',
  level: 0,
  inputLevel: 0,
  elapsed: 0,
  needsPlay: false,
}

// Preserve the server's cooldown when navigating away and back within Vivant.
let retryAt = 0
const remaining = () => Math.max(0, Math.ceil((retryAt - Date.now()) / 1000))

export function useVoice() {
  const [state, setState] = useState(idle)
  const [retryAfterSeconds, setRetry] = useState(remaining)
  const coolingDown = retryAfterSeconds > 0
  const current = useRef<VoiceSession | null>(null)
  const retryWrite = useRef<(() => void) | undefined>(undefined)

  useEffect(() => {
    if (!coolingDown) return
    const timer = window.setInterval(() => setRetry(remaining()), 1000)
    return () => window.clearInterval(timer)
  }, [coolingDown])

  useEffect(() => {
    function leave() {
      const session = current.current
      current.current = null
      session?.stop(true)
    }
    function hide() {
      leave()
      setState(idle)
    }
    window.addEventListener('pagehide', hide)
    return () => {
      window.removeEventListener('pagehide', hide)
      leave()
    }
  }, [])

  const start = useCallback((mode: VoiceMode, memory?: VoiceMemoryOptions) => {
    if (current.current) return
    const wait = remaining()
    if (wait) {
      setRetry(wait)
      return
    }
    const session = createVoiceSession(
      mode,
      (patch) => {
        if (current.current === session) setState((previous) => ({ ...previous, ...patch }))
      },
      (seconds) => {
        retryAt = Date.now() + seconds * 1000
        setRetry(remaining())
      },
      () => {
        if (current.current !== session) return
        current.current = null
        setState((previous) => ({
          ...previous,
          mode: null,
        }))
      },
      memory,
    )
    if (session.retryMemory) retryWrite.current = session.retryMemory
    current.current = session
    setState({ ...idle, mode })
    void session.connect()
  }, [])

  const stop = useCallback(() => current.current?.stop(), [])
  const resume = useCallback(() => {
    void current.current?.resume()
  }, [])
  const retryMemory = useCallback(() => retryWrite.current?.(), [])
  return { ...state, retryAfterSeconds, start, stop, resume, retryMemory }
}
