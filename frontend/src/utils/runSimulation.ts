/**
 * Entry point for starting a flow simulation from the UI (SimulationPanel).
 *
 * Plans the flow per model (email via a mail server, web/download as
 * request+response round trip, ping as echo), evaluates every leg with the
 * network engine, and animates the result. On failure the successful prefix
 * is still animated so the packet visibly dies where the network would drop
 * it, and the reason is surfaced as a toast. The run is told how the
 * question ends: the device that answers, or the one it stops on, says so
 * with its lamp once the packet has got there.
 */

import { toast } from 'sonner';
import { useNetworkStore } from '@/store/networkStore';
import { useSimulationStore } from '@/store/simulationStore';
import { planAndEvaluateFlow } from '@/engine';
import { liveTopology } from '@/utils/liveTopology';
import { flowOutcome } from '@/utils/answerOutcome';
import { flowAnimation } from '@/utils/errorTrip';
import { getT } from '@/i18n';
import type { FlowModelType } from '@/types';

/** Returns true when an animation was started */
export function runFlowSimulation(
  sourceId: string,
  targetId: string,
  flowModel: FlowModelType
): boolean {
  const topology = liveTopology();
  const { globalNetworkSettings } = useNetworkStore.getState();
  // (the words of the notices, in the language of the moment the simulation is asked for)
  const { notices } = getT().simulation;

  if (topology.devices.length < 2) {
    toast.warning(notices.addTwoDevices);
    return false;
  }
  if (!sourceId || !targetId) {
    toast.warning(notices.chooseBothEnds);
    return false;
  }
  // (a device pings itself without the packet leaving it; the rest needs two)
  if (sourceId === targetId && flowModel !== 'ping') {
    toast.warning(notices.sameDevice);
    return false;
  }

  const result = planAndEvaluateFlow(flowModel, sourceId, targetId, topology, {
    emailMode: globalNetworkSettings.emailMode ?? 'auto',
  });
  if (result.verdict === 'success' && result.animationPath.length < 2) {
    // Answered by the device itself: nothing travels, the device says so at once
    useSimulationStore.getState().leaveAnswer(flowOutcome(result, flowModel));
    const device = topology.devices.find((d) => d.id === sourceId);
    toast.success(notices.loopback(device?.label ?? sourceId));
    return false;
  }
  // (a flow that fails with an ICMP error goes on with the error's way back to the sender)
  const animation = flowAnimation(result);
  const start = () =>
    useSimulationStore
      .getState()
      .startSimulation(
        animation.path,
        flowModel,
        animation.links,
        flowOutcome(result, flowModel),
        animation.icmpFrom
      );

  if (result.verdict === 'success') {
    start();
    return true;
  }

  // Failure: animate up to the drop point when there is a prefix to show;
  // a question that does not even leave says where it stops at once
  const started = animation.path.length >= 2;
  if (started) start();
  else useSimulationStore.getState().leaveAnswer(flowOutcome(result, flowModel));
  // (the reason is the engine's own, as it wrote it: in English in every language)
  toast.error(notices.failed(flowModel), {
    description: result.failureReason ?? notices.unknownReason,
  });
  return started;
}
