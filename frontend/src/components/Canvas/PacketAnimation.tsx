/**
 * Packet Animation Logic Component
 * Moves the packet of a simulation along its path, one cable at a time, and
 * keeps simulationStore up to date. The drawing of the packet itself is done
 * by CustomEdge (SVG animateMotion), which reads the cable and the duration
 * from the store.
 *
 * One run at a time: a new `startSimulation`, a stop or an unmount cancels
 * the run in progress at once, so two packets never fight over the store.
 *
 * A run can end with an ICMP error going back to the sender (`icmpFrom` in
 * the store): its stretches are drawn by CustomEdge with the look of a failure.
 *
 * A run that gets to its end leaves its answer on the canvas (see
 * simulationStore). The answer is about the drawing as it was: any change
 * to the devices or to the cables takes it away.
 */

import { useEffect } from 'react';
import { useReactFlow } from 'reactflow';
import { useSimulationStore } from '@/store/simulationStore';
import { useNetworkStore } from '@/store/networkStore';
import { usePresentationStore } from '@/store/presentationStore';
import { END_PAUSE_MS, HOP_PAUSE_MS, edgeDuration, pickConnection } from '@/utils/packetTiming';
import { DEVICE_METRICS, deviceHeight } from '@/utils/deviceGeometry';
import { liveSpanningTree } from '@/utils/useSpanningTree';

const PacketAnimation = () => {
  const reactFlowInstance = useReactFlow();

  const isRunning = useSimulationStore((state) => state.isRunning);
  const runId = useSimulationStore((state) => state.runId);

  // The answer left by a run does not outlive the drawing it was about
  // (the store is listened to directly: nothing here is drawn again for it)
  useEffect(
    () =>
      useNetworkStore.subscribe((state, before) => {
        if (state.devices !== before.devices || state.connections !== before.connections) {
          useSimulationStore.getState().clearAnswer();
        }
      }),
    []
  );

  useEffect(() => {
    if (!isRunning) return;

    const simulation = useSimulationStore.getState();
    const { path, links, icmpFrom } = simulation;
    if (path.length < 2) {
      simulation.stopSimulation();
      return;
    }

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    /** Resolves after `ms`, or never when the run is cancelled meanwhile */
    const wait = (ms: number) =>
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, ms);
      });

    const animate = async () => {
      for (let i = 0; i < path.length - 1; i++) {
        const fromId = path[i];
        const toId = path[i + 1];
        const store = useSimulationStore.getState();
        const { speed } = store;

        store.setCurrentHop(i);
        store.setActiveDevice(fromId);

        const fromNode = reactFlowInstance.getNode(fromId);
        const toNode = reactFlowInstance.getNode(toId);
        const connection = pickConnection(
          useNetworkStore.getState().connections,
          fromId,
          toId,
          links[i],
          // (two cables between the same two devices, one of them blocked: the packet
          // takes the other, and never travels over the blocked one unless it is the only one)
          [...usePresentationStore.getState().failedConnections, ...liveSpanningTree().blocked.keys()]
        );
        // A device or a cable removed while the packet travels, or the next
        // leg starting on another device (a mail fetched by its recipient):
        // skip the stretch
        if (!fromNode || !toNode || !connection) {
          // The error starts on its router, with no cable from where the packet was dropped:
          // it appears there after a stop, as a new packet. Meanwhile no cable
          // carries a packet (still naming the last one, with the hop gone on,
          // would start the packet of the flow on it once more)
          if (icmpFrom !== null && i === icmpFrom - 1) {
            store.setCurrentConnection(null);
            await wait(HOP_PAUSE_MS / useSimulationStore.getState().speed);
            if (cancelled) return;
          }
          continue;
        }

        const centre = (node: typeof fromNode) => ({
          x: node.position.x + (node.width ?? DEVICE_METRICS.width) / 2,
          y: node.position.y + (node.height ?? deviceHeight(true)) / 2,
        });
        const from = centre(fromNode);
        const to = centre(toNode);
        const duration = edgeDuration(Math.hypot(to.x - from.x, to.y - from.y), speed);

        // This starts the packet on the cable (CustomEdge)
        store.setCurrentConnection(connection.id, connection.source !== fromId, duration);
        await wait(duration);
        if (cancelled) return;

        // Arrived: stop a moment on every device that is not the last
        useSimulationStore.getState().setActiveDevice(toId);
        if (i < path.length - 2) {
          await wait(HOP_PAUSE_MS / speed);
          if (cancelled) return;
        }
      }

      useSimulationStore.getState().setCurrentConnection(null);
      await wait(END_PAUSE_MS / useSimulationStore.getState().speed);
      if (cancelled) return;
      useSimulationStore.getState().finishSimulation();
    };

    void animate();

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [isRunning, runId, reactFlowInstance]);

  // This component only manages logic, no visual rendering
  return null;
};

export default PacketAnimation;
