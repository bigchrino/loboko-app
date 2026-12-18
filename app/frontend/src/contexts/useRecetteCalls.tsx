import { useEffect, useRef, useState } from 'react';
import { supabase } from '@/lib/supabase';

type Mode = 'voice' | 'video';
type CallState = 'ringing' | 'accepted' | 'active' | 'rejected' | 'cancelled' | 'ended' | 'missed';
type Call = {
  id: string;
  caller_id: string;
  callee_id: string;
  state: CallState;
  mode: Mode;
  deadline: string;
};
type ActiveCall = { call: Call; name: string };
type SignalKind = 'offer' | 'answer' | 'ice';
type Signal = {
  id: string;
  kind: SignalKind;
  payload: RTCSessionDescriptionInit | RTCIceCandidateInit;
};

const callColumns = 'id,caller_id,callee_id,state,mode,deadline';
const ongoing = (state: CallState) => ['ringing', 'accepted', 'active'].includes(state);
const expired = (call: Call) => Date.parse(call.deadline) <= Date.now();

async function command(id: string, action: string, peer?: string, mode?: Mode): Promise<Call> {
  const { data, error } = await supabase.rpc('loboko_call_v2_command', {
    p_id: id, p_action: action, ...(peer && { p_peer: peer, p_mode: mode }),
  }).abortSignal(AbortSignal.timeout(8000));
  const call = Array.isArray(data) && data.length === 1 ? data[0] : data;
  if (error || !call || call.id !== id) throw new Error('Commande d’appel indisponible');
  return call;
}

async function send(callId: string, kind: SignalKind, payload: Signal['payload']) {
  const { error } = await supabase.rpc('loboko_call_v2_signal', {
    p_id: crypto.randomUUID(), p_call: callId, p_kind: kind, p_payload: payload,
  }).abortSignal(AbortSignal.timeout(8000));
  if (error) throw new Error('Signal d’appel indisponible');
}

export function useRecetteCalls(owner: string) {
  const [incoming, setIncoming] = useState<ActiveCall | null>(null);
  const [active, setActive] = useState<ActiveCall | null>(null);
  const [error, setError] = useState('');
  const busy = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!owner || active) return;
    let live = true;
    let loading = false;
    let displayNames = new Map<string, string>();
    async function refresh() {
      if (loading || busy.current || document.hidden) return;
      loading = true;
      try {
        const { data, error } = await supabase.from('loboko_calls_v2').select(callColumns)
          .eq('callee_id', owner).eq('state', 'ringing').gt('deadline', new Date().toISOString())
          .order('deadline').limit(1).abortSignal(AbortSignal.timeout(5000)).maybeSingle();
        if (error || !live || busy.current) return;
        const call = data as Call | null;
        if (!call || expired(call)) {
          setIncoming(null);
          return;
        }
        if (!displayNames.has(call.caller_id)) {
          const profile = await supabase.from('profile_directory').select('display_name,username')
            .eq('user_id', call.caller_id).abortSignal(AbortSignal.timeout(5000)).maybeSingle();
          if (displayNames.size >= 50) displayNames = new Map();
          displayNames.set(call.caller_id, profile.data?.display_name || profile.data?.username || 'Correspondant');
        }
        if (live && !busy.current && !expired(call)) {
          setIncoming({ call, name: displayNames.get(call.caller_id) ?? 'Correspondant' });
        }
      } finally {
        loading = false;
      }
    }
    const poll = () => { void refresh().catch(() => undefined); };
    const timer = window.setInterval(poll, 1800);
    document.addEventListener('visibilitychange', poll);
    poll();
    return () => {
      live = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [owner, active]);

  useEffect(() => {
    if (!incoming) return;
    const timer = window.setTimeout(() => {
      setIncoming(current => current?.call.id === incoming.call.id ? null : current);
    }, Math.max(0, Date.parse(incoming.call.deadline) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [incoming]);

  async function startCall(peer: string, name: string, mode: Mode) {
    if (!owner || busy.current || active || incoming) return;
    busy.current = true;
    setError('');
    try {
      const call = await command(crypto.randomUUID(), 'start', peer, mode);
      if (mounted.current && call.caller_id === owner && ongoing(call.state)) setActive({ call, name });
    } catch {
      if (mounted.current) setError('Impossible de lancer l’appel. Réessayez.');
    } finally {
      busy.current = false;
    }
  }

  async function answer(invitation: ActiveCall, accept: boolean) {
    if (busy.current || expired(invitation.call)) return;
    busy.current = true;
    setError('');
    try {
      const call = await command(invitation.call.id, accept ? 'accept' : 'hangup');
      if (!mounted.current) return;
      setIncoming(null);
      if (accept && call.callee_id === owner && ongoing(call.state)) {
        setActive({ call, name: invitation.name });
      }
    } catch {
      if (mounted.current) setError('La réponse à l’appel a échoué. Réessayez.');
    } finally {
      busy.current = false;
    }
  }

  return {
    startCall,
    inCall: Boolean(active || incoming),
    overlay: <>
      {error && <div role="status" className="fixed bottom-20 right-4 z-[200] rounded-xl bg-black p-3 text-white">
        {error} <button type="button" onClick={() => setError('')}>Fermer</button>
      </div>}
      {!active && incoming && <section aria-label="Appel entrant" className="fixed inset-x-4 top-4 z-[200] mx-auto max-w-sm rounded-2xl bg-black p-5 text-white">
        <p>{incoming.name} vous appelle en {incoming.call.mode === 'video' ? 'vidéo' : 'audio'}</p>
        <div className="mt-4 flex gap-4">
          <button type="button" onClick={() => void answer(incoming, true)}>Accepter</button>
          <button type="button" onClick={() => void answer(incoming, false)}>Refuser</button>
        </div>
      </section>}
      {active && <RecetteCall key={active.call.id} initial={active} owner={owner}
        onClose={message => {
          setActive(null);
          setError(message ?? '');
        }} />}
    </>,
  };
}

function RecetteCall({ initial, owner, onClose }: {
  initial: ActiveCall;
  owner: string;
  onClose: (message?: string) => void;
}) {
  const { id, caller_id: caller, mode } = initial.call;
  const [state, setState] = useState<CallState>(initial.call.state);
  const [muted, setMuted] = useState(false);
  const remoteVideo = useRef<HTMLVideoElement>(null);
  const localVideo = useRef<HTMLVideoElement>(null);
  const local = useRef<MediaStream | null>(null);
  const finish = useRef<(message?: string) => void>(() => undefined);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    let live = true;
    let pc: RTCPeerConnection | undefined;
    let timer: number | undefined;
    let expiryTimer: number | undefined;
    let callDeadline = Date.parse(initial.call.deadline);
    let leaseDeadline = Infinity;
    let remoteDescription = false;
    const pendingIce: RTCIceCandidateInit[] = [];
    const seen = new Set<string>();

    function release() {
      live = false;
      window.clearTimeout(timer);
      window.clearTimeout(expiryTimer);
      pc?.close();
      local.current?.getTracks().forEach(track => track.stop());
      local.current = null;
    }
    function end(message?: string, notify = true) {
      if (!live) return;
      release();
      if (notify) void command(id, 'hangup').catch(() => undefined);
      close.current(message);
    }
    finish.current = message => end(message);

    function armExpiry() {
      window.clearTimeout(expiryTimer);
      expiryTimer = window.setTimeout(() => end(), Math.min(callDeadline, leaseDeadline) - Date.now());
    }

    async function publishDescription(description: RTCSessionDescriptionInit) {
      if (!pc || !live || !description.sdp) return;
      await pc.setLocalDescription(description);
      if (live) await send(id, description.type as 'offer' | 'answer', {type: description.type, sdp: description.sdp});
    }

    async function readSignals() {
      if (!pc || !live) return;
      const { data, error } = await supabase.from('loboko_call_signals_v2').select('id,kind,payload')
        .eq('call_id', id).neq('sender_id', owner).order('created_at').order('id')
        .limit(256).abortSignal(AbortSignal.timeout(5000));
      if (error) throw error;
      for (const signal of (data ?? []) as Signal[]) {
        if (!live) return;
        if (seen.has(signal.id)) continue;
        seen.add(signal.id);
        if (signal.kind === 'ice') {
          const candidate = signal.payload as RTCIceCandidateInit;
          if (remoteDescription) await pc.addIceCandidate(candidate).catch(() => undefined);
          else pendingIce.push(candidate);
          continue;
        }
        if ((signal.kind === 'answer') !== (owner === caller)) continue;
        await pc.setRemoteDescription(signal.payload as RTCSessionDescriptionInit);
        remoteDescription = true;
        for (const candidate of pendingIce.splice(0)) await pc.addIceCandidate(candidate).catch(() => undefined);
        if (signal.kind === 'offer') await publishDescription(await pc.createAnswer());
      }
    }

    async function poll() {
      try {
        const { data, error } = await supabase.from('loboko_calls_v2').select(callColumns)
          .eq('id', id).abortSignal(AbortSignal.timeout(5000)).maybeSingle();
        if (!live) return;
        if (error) throw error;
        const call = data as Call | null;
        if (!call || !ongoing(call.state) || expired(call)) {
          end(call?.state === 'rejected' ? 'Appel refusé.' : undefined, false);
          return;
        }
        callDeadline = Date.parse(call.deadline);
        armExpiry();
        setState(call.state);
        await readSignals();
      } catch {
        // Keep the expiry timer independent of failed requests.
      } finally {
        if (live) timer = window.setTimeout(() => void poll(), 900);
      }
    }

    async function open() {
      armExpiry();
      void poll();
      try {
        const {data, error} = await supabase.functions.invoke('issue-call-turn', { body: { call_id: id } });
        if (!live) return;
        const deadline = Date.parse(data?.expires_at);
        const urls = data?.urls;
        if (error || !Array.isArray(urls) || urls.length === 0 ||
            !urls.every(url => typeof url === 'string' && /^turns?:/.test(url)) ||
            typeof data.username !== 'string' || typeof data.credential !== 'string' ||
            !Number.isFinite(deadline) || deadline - Date.now() < 10000) {
          throw new Error('Relais TURN indisponible');
        }
        leaseDeadline = deadline;
        armExpiry();
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: mode === 'video' });
        if (!live) {
          stream.getTracks().forEach(track => track.stop());
          return;
        }
        local.current = stream;
        if (localVideo.current) localVideo.current.srcObject = stream;
        pc = new RTCPeerConnection({ iceTransportPolicy: 'relay',
          iceServers: [{urls, username: data.username, credential: data.credential}] });
        pc.ontrack = event => {
          const element = remoteVideo.current;
          if (!element || !live) return;
          if (event.streams[0]) element.srcObject = event.streams[0];
          else {
            const stream = element.srcObject instanceof MediaStream ? element.srcObject : new MediaStream();
            stream.addTrack(event.track);
            element.srcObject = stream;
          }
          void element.play().catch(() => undefined);
        };
        pc.onicecandidate = event => {
          if (!event.candidate || !live) return;
          const {candidate, sdpMid, sdpMLineIndex} = event.candidate.toJSON();
          if (candidate) void send(id, 'ice', {candidate, sdpMid, sdpMLineIndex}).catch(() => undefined);
        };
        pc.onconnectionstatechange = () => {
          if (!live || !pc) return;
          if (pc.connectionState === 'connected') {
            void command(id, 'connected').catch(() => end('La connexion n’a pas pu être confirmée.'));
          }
          if (pc.connectionState === 'failed') end('Connexion audio/vidéo interrompue.');
        };
        for (const track of stream.getTracks()) pc.addTrack(track, stream);
        if (owner === caller) await publishDescription(await pc.createOffer());
      } catch {
        end('Impossible de connecter le micro, la caméra ou le relais TURN.');
      }
    }

    void open();
    return release;
  }, [id, caller, initial.call.deadline, mode, owner]);

  function toggleMute() {
    const next = !muted;
    local.current?.getAudioTracks().forEach(track => { track.enabled = !next; });
    setMuted(next);
  }

  return <section aria-label={mode === 'video' ? 'Appel vidéo' : 'Appel audio'}
    className="fixed inset-0 z-[200] flex flex-col items-center justify-center gap-4 bg-black p-5 text-white">
    <h2>{initial.name}</h2>
    <p role="status">{state === 'active' ? 'En appel' : state === 'ringing' ? 'Appel en cours…' : 'Connexion…'}</p>
    <video ref={remoteVideo} autoPlay playsInline controls={mode === 'voice'}
      className={mode === 'video' ? 'max-h-[55vh] max-w-full' : 'h-10 w-56'} />
    {mode === 'video' && <video ref={localVideo} autoPlay playsInline muted className="h-24 rounded-lg" />}
    <div className="flex gap-5">
      <button type="button" onClick={toggleMute}>{muted ? 'Activer le micro' : 'Couper le micro'}</button>
      <button type="button" onClick={() => finish.current()} className="rounded-full bg-red-600 px-5 py-2">Raccrocher</button>
    </div>
  </section>;
}
