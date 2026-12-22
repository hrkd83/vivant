import { hayatoVoice } from '../server/schema.ts'
import { createVoiceAdvisor } from './voiceAdvisor.ts'
import { createVoiceMemory, type VoiceMemoryOptions } from './voiceMemory.ts'
import { appCredentials, isContainerApp } from './appRequest.ts'

export type VoiceMode = 'mic' | 'preview' | 'check'
export type VoiceState = {
  mode: VoiceMode | null
  status: string
  heard: string
  said: string
  level: number
  inputLevel?: number
  elapsed: number
  expiresAt?: number
  needsPlay: boolean
  advisorStatus?: string
}

function gatherIce(pc: RTCPeerConnection, signal: AbortSignal) {
  if (pc.iceGatheringState === 'complete') return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(cancel, 8000)
    function clear() {
      window.clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      pc.removeEventListener('icegatheringstatechange', check)
    }
    function check() {
      if (pc.iceGatheringState === 'complete') {
        clear()
        resolve()
      }
    }
    function cancel() {
      clear()
      reject(new Error('ICE'))
    }
    signal.addEventListener('abort', cancel, { once: true })
    pc.addEventListener('icegatheringstatechange', check)
    if (signal.aborted) cancel()
  })
}

function stopTracks(stream?: MediaStream) {
  stream?.getTracks().forEach((track) => track.stop())
}

export function createVoiceSession(
  mode: VoiceMode,
  update: (patch: Partial<VoiceState>) => void,
  throttle: (seconds: number) => void,
  released: () => void,
  memoryOptions?: VoiceMemoryOptions,
) {
  const mic = mode === 'mic'
  const memory = mic && memoryOptions ? createVoiceMemory(memoryOptions) : undefined
  const controller = new AbortController()
  const { signal } = controller
  const options: RequestInit = {
    signal,
    credentials: appCredentials(),
    redirect: 'error',
    cache: 'no-store',
  }
  let peer: RTCPeerConnection | undefined
  let events: RTCDataChannel | undefined
  let advisor: ReturnType<typeof createVoiceAdvisor> | undefined
  let stream: MediaStream | undefined
  let player: HTMLAudioElement | undefined
  let context: AudioContext | undefined
  let source: AudioBufferSourceNode | undefined
  let inbound: MediaStreamAudioSourceNode | undefined
  let analyser: AnalyserNode | undefined
  let sink: MediaStreamAudioDestinationNode | undefined
  let deadline: number, connectTimeout: number, ticker: number, meter: number, grace: number
  let started = false,
    closed = false,
    sentAt: number | undefined,
    audible = false
  let heard = '',
    said = ''
  let lastActivity = 0,
    energy = 0,
    lastLevel = 0
  let measurement: string | undefined, openedAt: number | undefined

  function reportDuration() {
    if (!measurement) return
    // Leave out microphone permission, agent startup, SDP and ICE negotiation.
    const seconds =
      openedAt === undefined ? 0 : Math.max(0, Math.round(performance.now() - openedAt)) / 1000
    // This local request must survive the voice session abort and pagehide.
    void fetch('/api/voice/duration', {
      method: 'POST',
      credentials: appCredentials(),
      redirect: 'error',
      keepalive: true,
      headers: { 'Content-Type': 'application/json', 'X-Vivant': 'local' },
      body: JSON.stringify({ measurement, seconds }),
    }).catch(() => {})
  }

  function release() {
    if (closed) return
    closed = true
    window.clearTimeout(grace)
    events?.close()
    peer?.close()
    released()
  }

  // Never wait for the peer's acknowledgement before stopping capture and playback.
  function finish(status: string, immediate = false, peerClosed = false) {
    if (signal.aborted) {
      if (immediate) release()
      return
    }
    controller.abort()
    reportDuration()
    window.clearTimeout(connectTimeout)
    window.clearTimeout(deadline)
    window.clearInterval(ticker)
    window.clearTimeout(meter)
    stopTracks(stream)
    if (player) {
      player.pause()
      player.srcObject = null
    }
    source?.disconnect()
    inbound?.disconnect()
    analyser?.disconnect()
    stopTracks(sink?.stream)
    if (context) void context.close().catch(() => {})
    memory?.finish()
    update({
      status,
      level: 0,
      inputLevel: 0,
      needsPlay: false,
      advisorStatus: undefined,
    })
    if (!peerClosed && events?.readyState === 'open') {
      try {
        events.send(JSON.stringify({ type: 'session.close' }))
        if (!immediate) {
          grace = window.setTimeout(release, 900)
          return
        }
      } catch {
        // Peer disconnected between checking readyState and sending.
      }
    }
    release()
  }

  function startClock() {
    const began = performance.now()
    ticker = window.setInterval(() => {
      update({ elapsed: Math.floor((performance.now() - began) / 1000) })
    }, 1000)
  }

  function startSample() {
    startClock()
    deadline = window.setTimeout(() => {
      update({ elapsed: 18 })
      if (!audible) return finish('18秒以内に応答音声を確認できませんでした')
      finish(
        heard.trim() && said.trim()
          ? '音声と字幕を確認しました（18秒で終了）'
          : '音声を受信しましたが字幕を確認できませんでした',
      )
    }, 18_000)
  }

  async function resume() {
    if (!mic || !player || signal.aborted) return
    try {
      await player.play()
      if (!signal.aborted) update({ needsPlay: false })
    } catch {
      if (!signal.aborted) update({ needsPlay: true })
    }
  }

  function receive({ track }: RTCTrackEvent) {
    if (signal.aborted || track.kind !== 'audio' || player) return
    try {
      track.onended = () => finish('音声の受信が終了しました')
      const remote = new MediaStream([track])
      player = new Audio()
      if (mic) {
        // Live handles pacing and interruptions on the full-duplex track.
        player.muted = false
        player.srcObject = remote
        void resume()
        return
      }
      // Chromium needs an active consumer to decode the incoming WebRTC track.
      // Keep it muted. Only an explicit preview routes received audio to speakers.
      player.muted = true
      player.volume = 0
      player.srcObject = remote
      void player.play().catch(() => {})
      if (!context) return finish('試験音声を準備できませんでした')
      inbound = context.createMediaStreamSource(remote)
      analyser = context.createAnalyser()
      analyser.fftSize = 8192
      if (mode === 'check') sink = context.createMediaStreamDestination()
      inbound.connect(analyser).connect(sink ?? context.destination)
    } catch {
      finish('応答音声を受信できませんでした')
    }
  }

  function monitor(pc: RTCPeerConnection) {
    const samples = new Float32Array(8192)
    let lastInputLevel = 0
    let previousInput: { id: string; energy: number; duration: number } | undefined
    async function sample() {
      if (signal.aborted) return
      let level = 0
      let inputLevel = 0
      if (analyser) {
        analyser.getFloatTimeDomainData(samples)
        for (const value of samples) level = Math.max(level, Math.abs(value))
      }
      const previousEnergy = energy
      const prior = previousInput
      previousInput = undefined
      try {
        const stats = await pc.getStats()
        if (signal.aborted) return
        stats.forEach((s) => {
          if (s.kind && s.kind !== 'audio') return
          // Read the existing mic source without adding a second audio path. A short
          // utterance can fall between two instantaneous audioLevel samples.
          if (mic && s.type === 'media-source') {
            const { id, audioLevel, totalAudioEnergy: energy, totalSamplesDuration: duration } = s
            if (Number.isFinite(audioLevel)) inputLevel = Math.max(inputLevel, audioLevel)
            if (Number.isFinite(energy) && Number.isFinite(duration)) {
              if (prior && prior.id === id && duration > prior.duration && energy >= prior.energy) {
                const rms = Math.sqrt((energy - prior.energy) / (duration - prior.duration))
                inputLevel = Math.max(inputLevel, rms)
              }
              previousInput = { id, energy, duration }
            }
          }
          if (s.type !== 'inbound-rtp') return
          energy = Math.max(energy, s.totalAudioEnergy || 0)
          level = Math.max(level, s.audioLevel || 0)
        })
      } catch {
        // A transient stats error should not interrupt a call.
      }
      if (signal.aborted) return
      level = Math.min(level, 1)
      inputLevel = Math.min(inputLevel, 1)
      const playing = level > 0.01 || energy - previousEnergy > 0.00001
      advisor?.mic(inputLevel, playing)
      if (lastLevel !== level || lastInputLevel !== inputLevel) update({ level, inputLevel })
      lastLevel = level
      lastInputLevel = inputLevel
      if (playing) {
        lastActivity = performance.now()
        if (!audible)
          update({ status: mic ? '通話中・音声受信済み' : mode === 'preview' ? '試聴中' : '音声受信済み' })
        audible = true
      }
      if (
        !mic &&
        sentAt !== undefined &&
        performance.now() - sentAt >= 3000 &&
        audible &&
        heard.trim() &&
        said.trim() &&
        performance.now() - lastActivity >= 2000
      )
        return finish(mode === 'preview' ? '試聴を終了しました' : '音声と字幕を確認しました')
      meter = window.setTimeout(sample, 120)
    }
    void sample()
  }

  function message({ data }: MessageEvent) {
    let event
    try {
      event = JSON.parse(data)
    } catch {
      return finish('受信イベントを読み取れませんでした')
    }
    if (event?.type === 'session.closed') {
      const expired = event.reason === 'expired'
      return finish(
        expired ? '接続先のセッション期限で通話が終了しました' : '通話を終了しました',
        true,
        true,
      )
    }
    if (signal.aborted) return
    if (event?.type === 'error') {
      if (event.error?.code === 'content_filter')
        return finish(
          '音声サービスのコンテンツフィルターにより通話が終了しました。自動再送はしていません。',
        )
      if (advisor?.acknowledge(event.error?.client_event_id, true)) return
      return finish('音声モデルでエラーが発生しました')
    }
    if (
      event?.type === 'session.thinking.appended' ||
      event?.type === 'session.commentary.appended' ||
      event?.type === 'session.instructions.appended'
    )
      advisor?.acknowledge(event.client_event_id, false)
    if (event?.type === 'session.delegation.created' && event.delegation?.target === 'client')
      advisor?.delegate(event.delegation.id, event.offset_ms)
    if (mic && event?.type === 'session.started') {
      const expiry = event.session?.expires_at
      // Provider expiry is informational. Never use it to stop or renew the call locally.
      if (Number.isSafeInteger(expiry) && expiry > 0 && expiry <= 8.64e12)
        update({ expiresAt: expiry * 1000 })
    }
    const voice = event?.session?.audio?.output?.voice
    if (typeof voice === 'string' && voice.toLowerCase() !== hayatoVoice)
      return finish('接続先の声が設定と異なるため終了しました')
    if (typeof event?.delta !== 'string') return
    if (event.type === 'session.input_transcript.delta') {
      heard += event.delta
      advisor?.input(event.delta, event.start_ms)
      lastActivity = performance.now()
      memory?.append('user', event.delta)
      update({ heard })
    }
    if (event.type === 'session.output_transcript.delta') {
      advisor?.output(event.delta)
      said += event.delta
      lastActivity = performance.now()
      memory?.append('assistant', event.delta)
      update({ said })
    }
  }

  async function connect() {
    if (started || signal.aborted) return
    started = true
    let failure = 'WebRTCを利用できません'
    try {
      if (!window.RTCPeerConnection) return finish(failure)
      if (mic) {
        if (!memory) return finish('ハヤトの相談先を選択してください')
        update({ status: 'マイクの許可を待っています' })
        failure = 'マイクを利用できません。ブラウザと端末の権限を確認してください。'
        const timeout = () => finish('接続がタイムアウトしました')
        connectTimeout = window.setTimeout(timeout, 30_000)
        stream = await navigator.mediaDevices.getUserMedia({ audio: true })
        // Stop can precede resolution of the permission prompt.
        if (signal.aborted) return stopTracks(stream)
        // Allow a cold Container App, a hosted session and the Live handshake
        // to start in sequence. Stop still releases the mic immediately.
        if (isContainerApp()) {
          window.clearTimeout(connectTimeout)
          connectTimeout = window.setTimeout(timeout, 150_000)
        }
      } else {
        startSample()
        update({ status: mode === 'preview' ? '試聴を準備中' : '疎通試験を準備中' })
        failure = '試験音声を準備できませんでした'
        context = new AudioContext()
        await context.resume()
        signal.throwIfAborted()
        const sample = await fetch('/preview.wav', options)
        if (!sample.ok) return finish(failure)
        const buffer = await context.decodeAudioData(await sample.arrayBuffer())
        signal.throwIfAborted()
        source = context.createBufferSource()
        source.buffer = buffer
        const outgoing = context.createMediaStreamDestination()
        stream = outgoing.stream
        source.connect(outgoing)
      }
      const track = stream.getAudioTracks()[0]
      if (!track || track.readyState === 'ended') return finish(failure)
      track.onended = () => finish(mic ? 'マイクが切断されました' : '音声の送信が終了しました')
      failure = 'WebRTCの接続を準備できませんでした'
      update({ status: 'WebRTCを準備中' })
      const pc = (peer = new RTCPeerConnection())
      pc.addTransceiver(track, { direction: 'sendrecv', streams: [stream] })
      pc.ontrack = receive
      pc.onconnectionstatechange = () => {
        if (['failed', 'disconnected', 'closed'].includes(pc.connectionState))
          finish('音声接続が切断されました', true)
      }
      events = pc.createDataChannel('oai-events')
      events.onmessage = message
      events.onclose = () => finish('音声接続が終了しました', true)
      events.onerror = () => finish('音声イベントを受信できませんでした')
      events.onopen = () => {
        if (signal.aborted) return
        openedAt ??= performance.now()
        window.clearTimeout(connectTimeout)
        if (source && context) {
          update({ status: '試験音声を送信中' })
          source.onended = () => {
            if (signal.aborted) return
            // A full-duplex model can acknowledge the greeting before the question ends.
            sentAt = performance.now()
            if (!audible) update({ status: 'AIハヤトの応答待ち' })
          }
          source.start(context.currentTime + 0.35)
        } else {
          startClock()
          update({ status: '通話中' })
        }
        monitor(pc)
      }
      const offer = await pc.createOffer()
      signal.throwIfAborted()
      await pc.setLocalDescription(offer)
      await gatherIce(pc, signal)
      signal.throwIfAborted()
      const sdp = pc.localDescription?.sdp
      if (!sdp) return finish(failure)
      failure = '音声セッションを開始できませんでした'
      update({ status: 'AIハヤトに接続中' })
      const response = await fetch('/api/voice', {
        ...options,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Vivant': 'local',
          'X-Vivant-External': 'confirmed',
          'X-Vivant-Voice-Meter': 'duration',
          ...(mic && { 'X-Vivant-Voice-Client': 'hayato-2' }),
        },
        body: JSON.stringify({ sdp, memory: memory?.scope }),
      })
      if (!response.ok) {
        const info = await response.json().catch(() => null)
        if (signal.aborted) return
        if (response.status === 429) {
          const seconds = Number(info?.retryAfterSeconds ?? response.headers.get('Retry-After'))
          throttle(Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : 30)
          failure = '音声モデルが混み合っています'
        }
        return finish(typeof info?.error === 'string' ? info.error : failure)
      }
      const meter = response.headers.get('X-Vivant-Voice-Measurement')
      if (meter && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(meter)) measurement = meter
      // This permission belongs to this exact WebRTC session and its server-selected destination.
      if (mic) {
        const id = response.headers.get('X-Vivant-Voice-Advisor')
        if (
          !memory ||
          response.headers.get('X-Vivant-Voice-Status') !== 'enabled' ||
          !id ||
          !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)
        ) {
          return finish('ハヤトと接続できないため、通話を開始できませんでした')
        }
        advisor = createVoiceAdvisor(
          memory,
          id,
          signal,
          sendContext,
          (advisorStatus) => update({ advisorStatus }),
          (lower) => {
            if (player) player.volume = lower ? 0.25 : 1
          },
        )
      }
      const answer = await response.text()
      signal.throwIfAborted()
      failure = 'WebRTCの応答を適用できませんでした'
      await pc.setRemoteDescription({ type: 'answer', sdp: answer })
    } catch {
      finish(failure)
    }
  }

  function sendContext(event: string | null) {
    if (!event || !memory?.active() || signal.aborted || events?.readyState !== 'open') return false
    try {
      events.send(event)
      return true
    } catch {
      return false
    }
  }

  return {
    connect,
    resume,
    retryMemory: memory?.retry,
    stop: (immediate = false) => finish(mic ? '通話を終了しました' : '試験を中止しました', immediate),
  }
}
