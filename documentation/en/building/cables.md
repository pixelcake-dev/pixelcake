---
title: "Cables and links"
description: "Drawing a cable between two devices, the port or card each end is attached to, and the type, label and colour of a link."
order: 3
---

A link is the line you draw between two devices; the cable is the thing it stands for. A link has two ends, and each end is attached to one interface of its device: a port on a switch, a router or a firewall, a network card on any other device ([Ports and network cards](ports-and-cards.md)). That attachment is what the engine reads: it follows a packet from interface to interface along the links, and applies to each end the settings of the port or the card it sits on.

## Drawing a cable {#draw}

![Two devices, a PC and a switch, are dragged apart; a cable is pulled from the right side of the PC, which turns orange, to the switch; the window of the link then shows eth0 on the PC and Port 1 on the switch.](../../media/cables/draw.en.mp4 "Drawing a cable, and the window of the link that shows where each end is attached.")

1. Move the pointer to an edge of a device. A band along each of the four sides of the frame, 12 units deep, starts a cable; the side under the pointer turns orange.
2. Press there and drag to another device. A line follows the pointer.
3. Let go anywhere over the other device. The cable ends on the side where you let go.

The cable is made at once. A click on it selects it, and the Delete key deletes it after a question, as “Delete link” does in the menu of the right click. Right click it for a menu with “Edit link” and “Delete link”. Two devices may be joined by more than one cable, as the two cables between Router-Core and SW-Core in the company sample, and each takes interfaces of its own. Between two switches a second cable closes a ring, and [spanning tree](spanning-tree.md) blocks one end of it. Nothing can be drawn or edited in presentation mode.

## The two ends {#ends}

When a cable is made, each end takes the first free interface of its device: the lowest-numbered port that is free and on, else the first card that is free and on; if every free one is off, the first of them. A PC takes `eth0`, a switch its port 1, then port 2. Pasted cables keep the interfaces of the cables they were copied from.

To see or change an end, right click the cable and choose “Edit link”. The window is titled with the two devices, and under “Interfaces” has one list for each end, titled "Interface on" and the name of the device ("Interface on PC-1"). A card or port that another cable already uses is in the list and cannot be chosen; one that is switched off is marked. An end with no interface says “Not assigned”: that is a device with no free port or card, or with none at all.

The lists hold ports and cards only. A [sub-interface](ports-and-cards.md#subinterfaces) of a router port is never the end of a cable: it uses the cable of its port, and the frames of its VLAN travel on that cable with their tag.

What an end is attached to decides what the engine can check on it:

- a port that is off, or a card that is off, stops the packet there, and the reason names it;
- the VLAN settings of a switch port decide which VLAN the packet is in on that cable: an access port puts it in its VLAN, a trunk carries the VLANs of its list with their tag and its native VLAN without one ([VLANs](vlans.md#access-and-trunk));
- the address of a router port, or of its sub-interface for the VLAN of the frame, and the gateway that goes with it, are checked against what the sender uses ([Addresses and gateways](addresses.md#gateway));
- the security zone of a firewall port decides which policy applies ([Firewall](../services/firewall.md#zones)).

An end that is **not attached** has none of this. The engine lets the packet through that end, skips the rules of the port, and writes a note on the answer: `link Router-Core–FW-Edge has no port binding on FW-Edge: per-port rules skipped`, or, when it is a router, that the gateway was not verified. On a firewall with rules, what comes in by such an end is blocked unless a rule allows it ([below](#firewall)). The window says the same under the lists: “Port state, security zone and gateway are checked only on the ends assigned to an interface.” A project that is opened gives each end that has none the first free interface again, with the one exception below.

## On a firewall with zones {#firewall}

On a firewall whose ports carry security zones the end is never attached by itself. Picking a port there would be picking a policy: the port decides the zone, and when no rule matches the zone decides what the firewall lets through. So a cable to such a firewall is made with that end not attached, and you choose the port in “Edit link”, under "Interface on" and the name of the firewall. The terminal does the same: `connect` leaves the end open and says so.

Until the port is chosen the firewall cannot tell which zone the cable is in, and its zone policy cannot decide for what comes in by that cable. A firewall with no rule switched on lets it through, with a note; FW-Edge has rules, so what no rule allows stops there, as on a router ([Firewall](../services/firewall.md#zones)). In the company sample, take away the cable from FW-Edge to Router-Core and draw it again, and the trace from the offices to the DMZ stops at the firewall:

```ncl sample=company
pixelcake> disconnect FW-Edge from Router-Core
disconnected FW-Edge ↔ Router-Core
pixelcake> connect FW-Edge to Router-Core
connected FW-Edge (unbound) ↔ Router-Core (port 4)
  FW-Edge has security zones, so the port of a new link is chosen by hand (right click on the link, Edit link, Interfaces): until then that end is not bound, per-port rules are skipped there, and what comes in by it is blocked unless a rule allows it
pixelcake> trace Customer-Portal from PC-Sales
Tracing route to Customer-Portal (172.16.0.10) from PC-Sales:
  1  ○ PC-Sales (PC)
  2  ○ SW-Offices (Switch)  — VLAN 10
  3  ○ SW-Core (Switch)  — VLAN 10
  4  ○ Router-Core (Router)  — routed: default route via 10.0.0.2 (port 4)
  5  ✗ FW-Edge (Firewall)  — firewall FW-Edge: no rule allows it, and the zone policy cannot decide: the link is not attached to a port
  note: link Router-Core–FW-Edge has no port binding on FW-Edge: per-port rules skipped
Trace failed (blocked): firewall FW-Edge: no rule allows it, and the zone policy cannot decide: the link is not attached to a port
```

The reason says what to do: attach the end. With the cable on port 1, the port in zone trust, the same trace passes again, by the zone policy (`no rule matches, zone policy trust → dmz allowed`). The commands are in [Devices and addresses](../terminal/devices-and-addresses.md#connect).

## Editing a link {#edit}

The same window, “Edit link”, sets how the cable looks:

- “Link type”: “None (default)”, or one of the types in Settings → Templates, which come as Access, Trunk, Uplink, Backbone and MPLS. A type gives the line its colour, its style (solid, dashed, dotted) and its thickness. “Colour preview” shows the result.
- “Bandwidth (e.g. 1 Gbps, 100 Mbps)”: a text, written on the cable.
- “Custom label”: another text, written under it. The samples use it for names such as `VLAN 10` and `Trunk 10, 20`.
- “Custom colour (optional)”: it overrides the colour of the type.

Press “Save” to keep the changes. **These four change what is drawn and nothing else.** The engine does not read the type, the bandwidth, the label or the colour: a cable labelled `VLAN 10` carries VLAN 10 only if the ports at its ends carry VLAN 10. [Templates](templates.md#built-in) says how to make a link type of your own.

## The time a packet takes {#delay}

A packet takes time on a cable. The group “Cable” of the same window says what the cable is and how long it is, and shows the time a packet takes on it, one way:

- “Medium”: “Automatic”, or what the cable is: “Copper (Ethernet)”, “Optical fibre”, “Wi-Fi”, or the line of a site to its provider: “DSL to the provider”, “Fibre to the provider (FTTH)”, “Mobile network 4G/5G”, “Satellite (geostationary)”. “Automatic” is Wi-Fi when one end is a laptop, a smartphone or a tablet and the other an access point, and copper otherwise: the laptops of the samples are on Wi-Fi with nothing set.
- “Length”, with its “Unit” (m or km): how long the cable is. Left empty, the cable has no length.
- “Delay (ms)”: a delay written by hand, one way, such as the latency a carrier promises for a line. Left empty, the delay is worked out from the medium and the length; written, it takes the place of both.
- “One-way delay” shows the time as the fields are typed, and what it comes from: `3.0 ms: fibre, 600 km`, `1.5 ms: Wi-Fi (automatic)`, `7.0 ms: written by hand`.

A length or a delay that is not a number, or is out of range (a cable longer than 40,000 km, a delay over 10,000 ms), is said under its field, and “Save” keeps nothing until it is put right.

The time of a cable is the time of its medium, plus 5 µs for every km of its length, which is how fast light goes in copper and in fibre:

| Medium | One way |
|---|---|
| Copper (Ethernet), optical fibre | the length alone: 0.005 ms a km, 3 ms for 600 km |
| Wi-Fi | 1.5 ms |
| DSL to the provider | 8 ms |
| Fibre to the provider (FTTH) | 1.5 ms |
| Mobile network 4G/5G | 15 ms |
| Satellite (geostationary) | 280 ms |

The devices a packet crosses take their time too, and so does the network a Cloud symbol stands for: [the time of a ping](../asking/how-the-engine-decides.md#time) says how it all adds up. The type of a link says what the link is for, never what it is made of: an MPLS link may be fibre or DSL. In the terminal, `show connections` prints the cable of every link and its time, and `link` sets them. The backup line of the two sites is a DSL line of each site to the carrier:

```ncl sample=two-sites
pixelcake> show connections of R-Backup
CONNECTIONS of R-Backup (2)
  R-HQ ↔ R-Backup  (uplink, 100 Mbps)  [port 3 ↔ port 1]  dsl: 8.0ms
  R-Backup ↔ R-Branch  (uplink, 100 Mbps)  [port 2 ↔ port 3]  dsl: 8.0ms
pixelcake> link R-HQ to R-Branch length 300 km
R-HQ ↔ R-Branch: length 300 km
  one way: 1.5ms (fibre, 300 km)
pixelcake> ping PC-Branch-1 from PC-HQ-1
Pinging PC-Branch-1 (192.168.2.11) from PC-HQ-1...
Reply from 192.168.2.11: hops=7 time=3.7ms
```

The commands are in [Devices and addresses](../terminal/devices-and-addresses.md#link).

## Limits {#limits}

> [!LIMITS]
> - A cable has a delay, not a speed. "Bandwidth" is a label: a packet takes the same time whatever it carries and however many packets cross the cable, and a large download takes as long as a ping. Bandwidth and the bottleneck of a path are not simulated.
> - There is no queue, no congestion, no jitter and no loss: every ping of a drawing takes the same time. The times of the media are typical values, not measured ones.
> - A cable has no failure of its own: it can be cut only in presentation mode, as a simulated failure.
> - Nothing stops a cable between two end devices, or from a device to itself. The engine follows what is drawn and then says why a packet cannot cross an end device.
> - A port can have one cable, and its sub-interfaces share it. A device with more cables than ports has the extra ends unattached.
