"""Server-owned GPT-Live WebRTC. Never route an unchecked remote track to the browser."""

import asyncio
from contextlib import asynccontextmanager
from fractions import Fraction
from urllib.parse import quote

import httpx
from aiortc import AudioStreamTrack, RTCConfiguration, RTCPeerConnection, RTCSessionDescription
from aiortc.contrib.media import MediaBlackhole
from av import AudioFrame
from websockets.asyncio.client import connect


class Microphone(AudioStreamTrack):
    def __init__(self):
        super().__init__()
        self.queue = asyncio.Queue(maxsize=32)
        self.pts = 0

    def clear(self):
        while not self.queue.empty():
            self.queue.get_nowait()

    async def push(self, pcm):
        # Never drop old words to make room for newer ones.
        async with asyncio.timeout(1.5):
            await self.queue.put(pcm[:960])
            await self.queue.put(pcm[960:])

    async def recv(self):
        # The AudioWorklet is the capture clock. A second independent 20 ms
        # sleep drifts, accumulating delay and eventually overflowing the queue.
        try:
            pcm = await asyncio.wait_for(self.queue.get(), 0.08)
        except TimeoutError:
            pcm = bytes(960)
        frame = AudioFrame(format="s16", layout="mono", samples=480)
        frame.planes[0].update(pcm)
        frame.sample_rate = 24000
        frame.pts = self.pts
        frame.time_base = Fraction(1, 24000)
        self.pts += 480
        return frame


class CreditLimit(Exception):
    pass


@asynccontextmanager
async def media_session(key, owner, config):
    pc = RTCPeerConnection(RTCConfiguration(iceServers=[]))
    mic = Microphone()
    pc.addTrack(mic)
    pc.createDataChannel("oai-events")
    # The authenticated sideband reflects the same output as timestamped PCM.
    # Drain the RTP copy locally to avoid buffering it a second time.
    sink = MediaBlackhole()
    pc.on("track", sink.addTrack)
    connected = asyncio.Event()
    headers = {"Authorization": f"Bearer {key}", "OpenAI-Safety-Identifier": owner}

    @pc.on("connectionstatechange")
    def on_state():
        if pc.connectionState in {"connected", "closed", "failed"}:
            connected.set()

    ws = None
    try:
        await pc.setLocalDescription(await pc.createOffer())
        async with httpx.AsyncClient(timeout=7) as client:
            result = await client.post(
                "https://api.openai.com/v1/live/sessions",
                headers=headers,
                json={
                    "session": config,
                    "transport": {"type": "webrtc", "sdp": pc.localDescription.sdp},
                },
            )
        if not result.is_success:
            if result.json().get("error", {}).get("code") == "credit_balance_exhausted":
                raise CreditLimit
            raise ValueError("Voice negotiation failed")
        answer = result.json()
        sid = quote(answer["session"]["id"], safe="")
        # Start ICE and DTLS while the separate event socket connects.
        await pc.setRemoteDescription(
            RTCSessionDescription(sdp=answer["transport"]["sdp"], type="answer")
        )
        await sink.start()
        ws = await connect(
            f"wss://api.openai.com/v1/live/sessions/{sid}/attach",
            additional_headers=headers,
            open_timeout=4,
            close_timeout=1,
            max_size=512000,
        )
        yield mic, ws, pc, connected
    finally:
        if ws is not None:
            await ws.close()
        await sink.stop()
        await pc.close()
