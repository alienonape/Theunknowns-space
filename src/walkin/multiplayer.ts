/**
 * Walk-in multiplayer client: heartbeat presence (instance assignment + other players' poses) and voice chat.
 * Voice is WebRTC audio, peer to peer, between players in the same instance who turned their mic on.
 * Signaling (offers / answers / ICE) rides on the presence heartbeat. Public STUN only, no external voice service.
 */
import type { ArcadeWorld } from "./scene";

export type MpPeer = { id: string; x: number; z: number; yaw: number; a?: number; n?: string; v?: number };
export type MpState = {
  status: "off" | "connecting" | "live" | "error";
  instance: number;
  count: number;
  cap: number;
  voice: "off" | "starting" | "on" | "denied" | "unsupported";
  voiceLinks: number;
};

const ID_KEY = "unknowns-mp-id";
const HEARTBEAT_MS = 1200;
const VOICE_RANGE = 28; // metres: voice links only to players in the same instance within this distance
const VOICE_MAX_LINKS = 8;

function myId() {
  try {
    let id = sessionStorage.getItem(ID_KEY) || "";
    if (!/^[a-z0-9]{8,40}$/.test(id)) {
      id = Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) => b.toString(36).padStart(2, "0")).join("").slice(0, 20);
      sessionStorage.setItem(ID_KEY, id);
    }
    return id;
  } catch {
    return Math.random().toString(36).slice(2, 14) + "x";
  }
}

type Sig = { to: string; type: "offer" | "answer" | "ice" | "bye"; data?: unknown };
type Link = { pc: RTCPeerConnection; polite: boolean; makingOffer: boolean; ignoreOffer: boolean; audio: HTMLAudioElement; pendingIce: RTCIceCandidateInit[] };

export class Multiplayer {
  readonly id = myId();
  world: ArcadeWorld;
  state: MpState = { status: "off", instance: 0, count: 0, cap: 48, voice: "off", voiceLinks: 0 };
  onState: ((s: MpState) => void) | null = null;
  private timer = 0;
  private busy = false;
  private stopped = false;
  private peers: MpPeer[] = [];
  private outbox: Sig[] = [];
  private stream: MediaStream | null = null;
  private links = new Map<string, Link>();
  private audioHost: HTMLDivElement | null = null;

  constructor(world: ArcadeWorld) { this.world = world; }

  private emit() { this.onState?.({ ...this.state }); }

  start() {
    if (this.timer) return;
    this.stopped = false;
    this.state.status = "connecting";
    this.emit();
    void this.beat();
    this.timer = window.setInterval(() => void this.beat(), HEARTBEAT_MS);
    window.addEventListener("pagehide", this.leave);
  }

  stop() {
    this.stopped = true;
    window.clearInterval(this.timer);
    this.timer = 0;
    window.removeEventListener("pagehide", this.leave);
    this.disableVoice(false);
    this.leave();
  }

  private leave = () => {
    try {
      const body = JSON.stringify({ id: this.id, leave: true });
      if (navigator.sendBeacon) navigator.sendBeacon("/api/arcade/presence", new Blob([body], { type: "application/json" }));
      else void fetch("/api/arcade/presence", { method: "POST", headers: { "content-type": "application/json" }, body, keepalive: true });
    } catch { /* ignore */ }
  };

  private pose() {
    const w = this.world;
    const yaw = w.player ? w.player.L.face : Math.PI + w.yaw;
    return { x: w.pos.x, z: w.pos.z, yaw, a: w.alienId || 0 };
  }

  private async beat() {
    if (this.busy || this.stopped) return;
    this.busy = true;
    const sig = this.outbox.splice(0, this.outbox.length);
    try {
      const res = await fetch("/api/arcade/presence", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: this.id, ...this.pose(), v: this.state.voice === "on", vs: this.state.voice === "on" || this.links.size > 0, sig }),
      });
      if (!res.ok) throw new Error("presence " + res.status);
      const data = (await res.json()) as { instance: number; count: number; cap: number; peers: MpPeer[]; sig?: { from: string; type: Sig["type"]; data?: unknown }[] };
      if (this.stopped) return;
      const prevInstance = this.state.instance;
      this.peers = Array.isArray(data.peers) ? data.peers : [];
      this.state.status = "live";
      this.state.instance = data.instance;
      this.state.count = data.count;
      this.state.cap = data.cap || 48;
      if (prevInstance && prevInstance !== data.instance) this.closeAllLinks();
      this.world.setRemotePlayers(this.peers);
      if (this.state.voice === "on") this.reconcileLinks();
      for (const m of data.sig || []) await this.onSignal(m);
      this.state.voiceLinks = [...this.links.values()].filter((l) => l.pc.connectionState === "connected").length;
      this.emit();
    } catch {
      if (sig.length) this.outbox.unshift(...sig);
      if (!this.stopped && this.state.status !== "live") { this.state.status = "error"; this.emit(); }
    } finally {
      this.busy = false;
    }
  }

  // ───────────────────────── voice ─────────────────────────
  async enableVoice() {
    if (this.state.voice === "on" || this.state.voice === "starting") return;
    if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === "undefined") {
      this.state.voice = "unsupported"; this.emit(); return;
    }
    this.state.voice = "starting"; this.emit();
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
    } catch {
      this.state.voice = "denied"; this.emit(); return;
    }
    this.state.voice = "on"; this.emit();
    this.reconcileLinks();
    void this.beat();
  }

  disableVoice(beat = true) {
    for (const id of [...this.links.keys()]) { this.outbox.push({ to: id, type: "bye" }); this.closeLink(id); }
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    if (this.state.voice === "on" || this.state.voice === "starting") this.state.voice = "off";
    this.state.voiceLinks = 0;
    this.emit();
    if (beat) void this.beat();
  }

  private reconcileLinks() {
    if (!this.stream) return;
    const me = this.pose();
    const near = this.peers
      .filter((p) => p.v && Math.hypot(p.x - me.x, p.z - me.z) <= VOICE_RANGE)
      .sort((a, b) => Math.hypot(a.x - me.x, a.z - me.z) - Math.hypot(b.x - me.x, b.z - me.z))
      .slice(0, VOICE_MAX_LINKS);
    const want = new Set(near.map((p) => p.id));
    for (const id of [...this.links.keys()]) if (!want.has(id)) this.closeLink(id);
    for (const p of near) if (!this.links.has(p.id)) this.openLink(p.id);
  }

  private openLink(peer: string) {
    const pc = new RTCPeerConnection({ iceServers: [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }] });
    const audio = document.createElement("audio");
    audio.autoplay = true;
    audio.setAttribute("playsinline", "true");
    if (!this.audioHost) {
      this.audioHost = document.createElement("div");
      this.audioHost.style.display = "none";
      this.audioHost.setAttribute("data-mp-audio", "");
      document.body.appendChild(this.audioHost);
    }
    this.audioHost.appendChild(audio);
    const link: Link = { pc, polite: this.id > peer, makingOffer: false, ignoreOffer: false, audio, pendingIce: [] };
    this.links.set(peer, link);
    this.stream?.getTracks().forEach((t) => pc.addTrack(t, this.stream!));
    pc.onicecandidate = (e) => { if (e.candidate) this.outbox.push({ to: peer, type: "ice", data: e.candidate.toJSON() }); };
    pc.ontrack = (e) => {
      audio.srcObject = e.streams[0] || new MediaStream([e.track]);
      void audio.play().catch(() => { /* retried on next gesture */ });
    };
    pc.onnegotiationneeded = async () => {
      try {
        link.makingOffer = true;
        await pc.setLocalDescription();
        this.outbox.push({ to: peer, type: "offer", data: pc.localDescription?.toJSON() });
      } catch { /* ignore */ } finally { link.makingOffer = false; }
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "failed") { this.closeLink(peer); }
    };
    return link;
  }

  private closeLink(peer: string) {
    const l = this.links.get(peer);
    if (!l) return;
    try { l.pc.close(); } catch { /* ignore */ }
    l.audio.srcObject = null;
    l.audio.remove();
    this.links.delete(peer);
  }

  private closeAllLinks() { for (const id of [...this.links.keys()]) this.closeLink(id); }

  private async onSignal(m: { from: string; type: Sig["type"]; data?: unknown }) {
    const from = String(m?.from || "");
    if (!/^[a-z0-9]{8,40}$/.test(from)) return;
    if (m.type === "bye") { this.closeLink(from); return; }
    if (this.state.voice !== "on" || !this.stream) return;
    let link = this.links.get(from);
    if (!link) {
      if (m.type !== "offer") return;
      link = this.openLink(from);
    }
    const pc = link.pc;
    try {
      if (m.type === "offer" || m.type === "answer") {
        const desc = m.data as RTCSessionDescriptionInit;
        const collision = desc.type === "offer" && (link.makingOffer || pc.signalingState !== "stable");
        link.ignoreOffer = !link.polite && collision;
        if (link.ignoreOffer) return;
        await pc.setRemoteDescription(desc);
        for (const c of link.pendingIce.splice(0)) await pc.addIceCandidate(c).catch(() => {});
        if (desc.type === "offer") {
          await pc.setLocalDescription();
          this.outbox.push({ to: from, type: "answer", data: pc.localDescription?.toJSON() });
        }
      } else if (m.type === "ice") {
        const c = m.data as RTCIceCandidateInit;
        if (!pc.remoteDescription) link.pendingIce.push(c);
        else await pc.addIceCandidate(c).catch(() => { if (!link!.ignoreOffer) { /* ignore */ } });
      }
    } catch { /* ignore bad signaling */ }
  }
}
