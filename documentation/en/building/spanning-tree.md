---
title: Spanning tree
description: What happens when switches are closed in a ring, which port is blocked and why, what a failure changes, and what a ring with nothing to open it does.
order: 5.5
---

Two switches joined by two cables, or three in a ring, have more than one way to each other. That is what keeps the network up when a cable breaks, but a frame sent to everybody would go round the ring for ever. Spanning tree opens the ring: the switches agree on one of them as the root, each keeps its best way towards it, and the ports left over are **blocked**. A blocked port carries no traffic until it is needed.

In PixelCake every switch takes part, as a switch does when it comes out of the box. The engine works out the tree from the drawing as it is, and every answer follows it.

## The tree {#tree}

The sample network “Two sites: main line and backup line” has a ring: at the head office SW-Core, SW-Floor-1 and SW-Floor-2 are each joined to the other two. One cable of the three must stay idle, and it is the one between the two floors.

```ncl sample=two-sites
pixelcake> show spanning-tree on SW-Floor-2
SW-Floor-2 — priority 32768, MAC 02:00:00:00:00:03
  root SW-Core, cost 20000 through port 8
  PORT    TOWARDS              ROLE        STATE       COST
  port 1  PC-HQ-2 (eth0)       designated  forwarding  20000
  port 7  SW-Floor-1 (port 7)  alternate   blocked     20000
  port 8  SW-Core (port 7)     root        forwarding  20000
pixelcake> trace PC-HQ-2 from PC-HQ-1
Tracing route to PC-HQ-2 (192.168.1.12) from PC-HQ-1:
  1  ○ PC-HQ-1 (PC)
  2  ○ SW-Floor-1 (Switch)
  3  ○ SW-Core (Switch)
  4  ○ SW-Floor-2 (Switch)
  5  ● PC-HQ-2 (PC)
Trace complete: destination reached.
```

Three rules decide, in this order:

1. **The root** is the switch with the lowest bridge priority. Between equal priorities it is the one with the lowest MAC address. Here SW-Core has priority 4096 and the others have 32768, the value of a switch nobody has set.
2. **The way to the root** of every other switch is the one that costs least. The cost of a port comes from the speed of its link, the lower of the speeds of its two ends: 2000000 for 10 Mbps, 200000 for 100 Mbps, 20000 for 1 Gbps, 8000 for 2.5 Gbps, 2000 for 10 Gbps. A port set to automatic follows the port at the other end, and two automatic ports count as 1 Gbps. Between two ways that cost the same, the one through the switch with the lower priority, then the lower MAC address, wins; then the lower port number.
3. **On every cable** one end carries its traffic towards the root: the end of the switch that is nearer to it. An end that is neither that nor the way to the root of its own switch is blocked.

Parts of the drawing that no chain of switches joins have a tree each, with a root each: in this sample the branch is a part of its own, and SW-Branch is its root. A router, a firewall, an Internet symbol or an end device ends a part. An access point, a hub or a switch where spanning tree is turned off takes no part and lets the messages of the others through.

## On the board and in the windows {#on-the-board}

A bar across a cable, near one of its ends, marks the port that is blocked. It is there while you draw and while you present, and in the image you export; hover over it to read the switch and the port. It is grey and not red: nothing is broken.

![The head office of the two sites. SW-Core is joined to SW-Floor-1 and SW-Floor-2, and the two floors are joined to each other. On the cable between the floors, near SW-Floor-2, a short bar crosses the cable: that port is blocked.](../../media/spanning-tree/ring.en.svg "The ring of the head office: the bar is the port of SW-Floor-2 that spanning tree blocks.")

- **The window of a switch**, tab “General”: the group “Spanning tree” has “STP enabled”, “STP mode”, “Bridge priority” and, read only, the “MAC address” of the switch and its “Role in the drawing”: “Root”, or the port it goes through towards the root.
- **The window of a cable** between switches says what each end does: “Forwarding” or “Blocked”, and the role of the port.

A switch gets its MAC address when it is added, and keeps it: the same drawing has the same root on every computer. A drawing saved before version 0.9.5 gets addresses for its switches when it is opened, in the order they were drawn.

## Choosing the root {#choosing-the-root}

Left alone, the root is the switch with the lowest MAC address, which is chance. Whoever designs a network chooses it: the switch in the middle, where most of the traffic goes anyway. Lower its priority in its window, or in the terminal. A priority is a multiple of 4096, from 0 to 61440.

```ncl sample=two-sites
pixelcake> spanning-tree priority 0 on SW-Floor-1
SW-Floor-1: bridge priority is now 0
  now: SW-Floor-1 and SW-Branch are the roots (was SW-Core and SW-Branch); 1 port is blocked
pixelcake> show spanning-tree on SW-Core
SW-Core — priority 4096, MAC 02:00:00:00:00:01
  root SW-Floor-1, cost 20000 through port 6
  PORT    TOWARDS              ROLE        STATE       COST
  port 1  Srv-File (eth0)      designated  forwarding  20000
  port 6  SW-Floor-1 (port 8)  root        forwarding  20000
  port 7  SW-Floor-2 (port 8)  designated  forwarding  20000
  port 8  R-HQ (port 1)        designated  forwarding  20000
```

With a floor switch as the root, the traffic of the other floor for the servers may have to cross the first floor. The commands are in [the reference of the terminal](../terminal/interfaces-and-vlans.md#spanning-tree).

## When something fails {#failures}

The tree follows the failures you simulate in [presentation mode](../asking/presentation.md#failures). Turn off SW-Core and the port between the two floors opens; its mark goes from the board, and the two PCs of the head office still reach each other. The answer says in a note that the port was blocked:

```ncl sample=two-sites presentation
pixelcake> fail SW-Core
SW-Core is down
pixelcake> trace PC-HQ-2 from PC-HQ-1
Tracing route to PC-HQ-2 (192.168.1.12) from PC-HQ-1:
  1  ○ PC-HQ-1 (PC)
  2  ○ SW-Floor-1 (Switch)
  3  ○ SW-Floor-2 (Switch)
  4  ● PC-HQ-2 (PC)
  note: port 7 on SW-Floor-2 was blocked by spanning tree and is now open: on a real network this takes less than a second with RSTP, 30 to 50 seconds with classic STP
Trace complete: destination reached.
```

Cut the idle cable instead, and nobody notices: it was not carrying anything.

```ncl continue
pixelcake> repair SW-Core
SW-Core is working again
pixelcake> fail link SW-Floor-1 to SW-Floor-2
link SW-Floor-1–SW-Floor-2 is down
pixelcake> ping PC-HQ-2 from PC-HQ-1
Pinging PC-HQ-2 (192.168.1.12) from PC-HQ-1...
Reply from 192.168.1.12: hops=5 time=0.26ms
```

## A VLAN left out {#vlan}

There is one tree for all the VLANs, and it does not look at which VLANs a trunk carries. When the only trunk that carries a VLAN is on the blocked cable, that VLAN stops there, and the answer says so. Here the two PCs of the floors are in VLAN 20, and only the cable between the floors carries it:

```ncl sample=two-sites
pixelcake> interface 1 access 20 on SW-Floor-1
port 1 on SW-Floor-1 is now an access port in VLAN 20
  SW-Floor-1 now applies VLANs port by port: the ports you did not set are in VLAN 1
pixelcake> interface 1 access 20 on SW-Floor-2
port 1 on SW-Floor-2 is now an access port in VLAN 20
  SW-Floor-2 now applies VLANs port by port: the ports you did not set are in VLAN 1
pixelcake> interface 8 trunk 1 on SW-Floor-1
port 8 on SW-Floor-1 is now a trunk carrying VLANs [1]
pixelcake> interface 8 trunk 1 on SW-Floor-2
port 8 on SW-Floor-2 is now a trunk carrying VLANs [1]
pixelcake> interface 7 trunk 1,20 on SW-Floor-1
port 7 on SW-Floor-1 is now a trunk carrying VLANs [1,20]
pixelcake> interface 7 trunk 1,20 on SW-Floor-2
port 7 on SW-Floor-2 is now a trunk carrying VLANs [1,20]
pixelcake> ping PC-HQ-2 from PC-HQ-1
Pinging PC-HQ-2 (192.168.1.12) from PC-HQ-1...
Ping failed (blocked): request: VLAN 20 does not get through: port 7 on SW-Floor-2, on the only way that carries it, is blocked by spanning tree
  dropped at: SW-Floor-2
```

The cure is the one of a real network: every trunk of the ring carries every VLAN that needs the ring.

```ncl continue
pixelcake> interface 8 trunk 1,20 on SW-Floor-1
port 8 on SW-Floor-1 is now a trunk carrying VLANs [1,20]
pixelcake> interface 8 trunk 1,20 on SW-Floor-2
port 8 on SW-Floor-2 is now a trunk carrying VLANs [1,20]
pixelcake> ping PC-HQ-2 from PC-HQ-1
Pinging PC-HQ-2 (192.168.1.12) from PC-HQ-1...
Reply from 192.168.1.12: hops=5 time=0.26ms
```

## A broadcast storm {#storm}

Spanning tree can be turned off, switch by switch: clear “STP enabled” in the window, or `spanning-tree off` in the terminal. As long as one switch of a ring takes part, it opens the ring. Turn it off on the last one and nothing does: the first frame sent to everybody goes round for ever and fills every cable. It is a broadcast storm, and the VLANs that go round the ring stop working on every switch the storm reaches. The answer gives it as the reason:

```ncl sample=two-sites
pixelcake> spanning-tree off on SW-Core
SW-Core: spanning tree is now off
  now: SW-Floor-1 and SW-Branch are the roots (was SW-Core and SW-Branch); 1 port is blocked
pixelcake> spanning-tree off on SW-Floor-1
SW-Floor-1: spanning tree is now off
  now: SW-Floor-2 and SW-Branch are the roots (was SW-Floor-1 and SW-Branch); 1 port is blocked
pixelcake> ping PC-HQ-2 from PC-HQ-1
Pinging PC-HQ-2 (192.168.1.12) from PC-HQ-1...
Reply from 192.168.1.12: hops=4 time=0.24ms
pixelcake> spanning-tree off on SW-Floor-2
SW-Floor-2: spanning tree is now off
  now: SW-Branch is the root (was SW-Floor-2 and SW-Branch); no port is blocked
  warning: loop without spanning tree: broadcast storm on SW-Core, SW-Floor-1, SW-Floor-2
pixelcake> ping PC-HQ-2 from PC-HQ-1
Pinging PC-HQ-2 (192.168.1.12) from PC-HQ-1...
Ping failed (blocked): request: loop without spanning tree: broadcast storm on SW-Core, SW-Floor-1, SW-Floor-2
  dropped at: SW-Floor-1
```

The window of each of those switches says it too. A storm needs somebody to turn spanning tree off: a ring of access points or hubs, with no switch in it, is not judged.

## Limits {#limits}

> [!LIMITS]
> - There is one tree for all the VLANs. PVST+ and MST can be chosen in “STP mode” and are kept, but the result is the same.
> - The cost comes from the speed of the ports: a cost or a priority written on a port is not modelled, and neither are the protections (BPDU guard, root guard, edge ports).
> - Two cables between the same two switches are not joined into one (link aggregation): one of the two is blocked.
> - The tree is the one the switches have settled on. The time it takes after a failure is written in a note, and not simulated.
> - Only switches take part. A loop that goes through a router or a firewall is not opened by spanning tree: the packet takes the shortest way, as [the engine decides](../asking/how-the-engine-decides.md).

## See also {#see-also}

- [show spanning-tree](../terminal/show.md#show-spanning-tree) and [spanning-tree](../terminal/interfaces-and-vlans.md#spanning-tree) in the terminal.
- [VLANs](vlans.md): access ports and trunks.
- [Presentation mode](../asking/presentation.md#failures): simulated failures.
