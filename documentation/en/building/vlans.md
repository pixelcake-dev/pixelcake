---
title: VLANs
description: Split the ports of a switch into networks that do not see each other, carry several of them on one cable, and route from one to another.
order: 5
---

A VLAN (virtual LAN) splits the ports of a switch into separate networks. Two devices on ports of different VLANs do not reach each other, even on the same switch, until a router joins the two networks. In PixelCake a VLAN is a number from 1 to 4094, set port by port on the switches, and the engine applies it to every packet it follows.

## Access and trunk ports {#access-and-trunk}

Each port of a switch works in one of two ways:

- An **access** port is in one VLAN. It is where an end device is connected: a PC, a printer, an access point. What leaves an access port carries no tag.
- A **trunk** port carries several VLANs on one cable, each frame with the tag of its VLAN, except the frames of one VLAN, the native VLAN, which cross untagged ([below](#native-vlan)). It joins two switches, or a switch and a router that serves several VLANs on one port ([below](#router-on-a-stick)). A trunk lists the VLANs it carries; a trunk with an empty list carries them all.

To set a port, open the window of the switch with a double click, go to the “Ports” tab and choose the port. Under “Port mode” choose “Access (end device)” and type the number in “VLAN (single)”, or choose “Trunk (between switches)” and type the list in “VLANs (comma-separated)”, for example `10, 20`. A trunk port also has the field “Native VLAN”. Nothing changes until you press “Save”.

## VLAN 1 and the ports you did not touch {#vlan-1}

A switch with no VLAN on any of its ports forwards everything as it comes: all its ports are one network. As soon as one port has a VLAN, the switch applies VLANs port by port, as real hardware does, and every port nobody set is an access port in VLAN 1. A trunk whose native VLAN is not 1 counts as a port with a VLAN.

This is the most common surprise. On the sample network “Office: two networks and a router”, put the two PCs in VLAN 10, one port at a time:

```ncl sample=office
pixelcake> interface 1 access 10 on SW-Office
port 1 on SW-Office is now an access port in VLAN 10
  SW-Office now applies VLANs port by port: the ports you did not set are in VLAN 1
pixelcake> ping PC-2 from PC-1
Pinging PC-2 (192.168.10.12) from PC-1...
Ping failed (blocked): request: VLAN 10 does not leave through port 2 on SW-Office: it is in the default VLAN 1
  dropped at: SW-Office
pixelcake> interface 2 access 10 on SW-Office
port 2 on SW-Office is now an access port in VLAN 10
pixelcake> ping PC-2 from PC-1
Pinging PC-2 (192.168.10.12) from PC-1...
Reply from 192.168.10.12: hops=3 time=0.22ms
pixelcake> ping Web-01 from PC-1
Pinging Web-01 (192.168.20.10) from PC-1...
Ping failed (blocked): request: VLAN 10 does not leave through port 8 on SW-Office: it is in the default VLAN 1
  dropped at: SW-Office
```

The two PCs reach each other again, but not the servers: port 8, the cable to Router-1, was left in VLAN 1, and the gateway of the PCs is on the other side of it. Put it in VLAN 10 too:

```ncl continue
pixelcake> interface 8 access 10 on SW-Office
port 8 on SW-Office is now an access port in VLAN 10
pixelcake> ping Web-01 from PC-1
Pinging Web-01 (192.168.20.10) from PC-1...
Reply from 192.168.20.10: hops=5 time=0.44ms
```

A switch also answers on its own address in VLAN 1 only: a switch whose ports are all in other VLANs is managed from a network of its own, as SW-Core and SW-Offices are in the company sample.

## One trunk, several VLANs {#trunk}

In the sample network “Company: offices, Wi-Fi, servers and DMZ” the desks of the offices are in VLAN 10 and the access point of the Wi-Fi in VLAN 20, on the same switch, SW-Offices. One cable takes both VLANs to SW-Core: port 8 of SW-Offices is a trunk for VLANs 10 and 20. SW-Core takes the trunk on its port 1 and gives each VLAN an access port towards Router-Core.

![The offices of the company sample. Router-Core is connected to SW-Core by two cables, labelled VLAN 10 and VLAN 20. SW-Core is connected to SW-Offices by one cable labelled Trunk 10, 20. SW-Offices is connected to PC-Accounts, PC-Sales and the printer, and by a cable labelled VLAN 20 to AP-Offices, which has Laptop-1 and Laptop-2 on its Wi-Fi.](../../media/vlans/offices-trunk.en.svg "The offices of the company sample: three desks in VLAN 10, the Wi-Fi in VLAN 20, one trunk between the two switches.")

`show vlans` lists every VLAN with the ports it is on, and the trunks that carry it:

```ncl sample=company
pixelcake> show vlans
VLAN   MEMBERS
1      SW-Offices (ports 5,6,7), SW-Core (ports 2,3,4,5,6), SW-Servers (ports 6,7)
10     SW-Offices (ports 1,2,3; trunk 8), SW-Core (port 7; trunk 1)
20     SW-Offices (port 4; trunk 8), SW-Core (port 8; trunk 1)
30     SW-Servers (ports 1,2,3,4,5,8)
```

Take VLAN 20 off the trunk and the Wi-Fi is cut off from the rest of the network. The reason names the port; the laptops lose their address as well, because their requests for one travel in VLAN 20 to the DHCP server on Router-Core:

```ncl continue
pixelcake> interface 8 trunk 10 on SW-Offices
port 8 on SW-Offices is now a trunk carrying VLANs [10]
pixelcake> ping Web-ERP from AP-Offices
Pinging Web-ERP (192.168.30.30) from AP-Offices...
Ping failed (blocked): request: VLAN 20 does not leave through port 8 on SW-Offices: it is a trunk carrying VLANs [10]
  dropped at: SW-Offices
pixelcake> ping Web-ERP from Laptop-1
Pinging Web-ERP (192.168.30.30) from Laptop-1...
Ping failed (error): request: Laptop-1 has no address: no DHCP server answers on its network
pixelcake> interface 8 trunk 10,20 on SW-Offices
port 8 on SW-Offices is now a trunk carrying VLANs [10,20]
pixelcake> ping Web-ERP from Laptop-1
Pinging Web-ERP (192.168.30.30) from Laptop-1...
Reply from 192.168.30.30: hops=7 time=3.6ms
```

## The native VLAN of a trunk {#native-vlan}

On a trunk the frames of one VLAN cross the cable without a tag: the native VLAN. It is VLAN 1 unless the port chooses another, in “Native VLAN” in the window of a trunk port (left empty, it is VLAN 1), or with `interface <n> native <vlan>` in the terminal. A frame that comes into a trunk untagged is put in the native VLAN of that trunk; if the trunk does not carry that VLAN, the frame is dropped, and the reason says `untagged traffic … is not carried`. The trunks of the company sample keep VLAN 1 as their native VLAN and carry only VLANs 10 and 20, so nothing crosses them untagged.

An untagged frame does not say which VLAN it was in, so the two ends of a cable must have the same native VLAN. When they do not, a frame that leaves one end untagged is put by the other end in its own native VLAN: it changes VLAN, as on real switches, and the answer has a note. Give the trunk of SW-Offices native VLAN 20 and the other end, on SW-Core, native VLAN 10, and the Wi-Fi of VLAN 20 arrives on SW-Core in VLAN 10:

```ncl sample=company
pixelcake> interface 8 native 20 on SW-Offices
port 8 on SW-Offices: native VLAN is now 20
  warning: port 1 on SW-Core, at the other end, puts untagged frames in VLAN 1: they change VLAN on this cable
pixelcake> interface 1 native 10 on SW-Core
port 1 on SW-Core: native VLAN is now 10
  warning: port 8 on SW-Offices, at the other end, puts untagged frames in VLAN 20: they change VLAN on this cable
pixelcake> trace Web-ERP from AP-Offices
Tracing route to Web-ERP (192.168.30.30) from AP-Offices:
  1  ○ AP-Offices (AccessPoint)
  2  ○ SW-Offices (Switch)  — VLAN 20
  3  ✗ SW-Core (Switch)  — VLAN 10 does not leave through port 8 on SW-Core: it is an access port in VLAN 20
  note: native VLAN mismatch between port 8 on SW-Offices (VLAN 20) and port 1 on SW-Core (VLAN 10): untagged frames change VLAN
Trace failed (blocked): VLAN 10 does not leave through port 8 on SW-Core: it is an access port in VLAN 20
pixelcake> show vlans
VLAN   MEMBERS
1      SW-Offices (ports 5,6,7), SW-Core (ports 2,3,4,5,6), SW-Servers (ports 6,7)
10     SW-Offices (ports 1,2,3; trunk 8), SW-Core (port 7; trunk 1)
20     SW-Offices (port 4; trunk 8), SW-Core (port 8; trunk 1)
30     SW-Servers (ports 1,2,3,4,5,8)
  SW-Offices port 8 is a trunk with native VLAN 20
  SW-Core port 1 is a trunk with native VLAN 10
```

The frame of the access point leaves SW-Offices untagged, as VLAN 20, and SW-Core takes it into VLAN 10, where the gateway of the Wi-Fi is not. The terminal warned of it at each change of native VLAN above, naming the port at the other end and the VLAN that port puts untagged frames in. `show vlans` lists, under the VLANs, every trunk whose native VLAN is not 1. The window says it under the field too: the switch at the other end of the cable must use the same native VLAN. To put it right, give both ends the same native VLAN, or leave both empty.

## From one VLAN to another {#between-vlans}

Two VLANs are two networks. A packet goes from one to the other only through a router, or a firewall, with an address in each: on a port in each VLAN, or on one port with a sub-interface for each ([below](#router-on-a-stick)). Each of those addresses is the gateway of the devices of its VLAN. In the company sample Router-Core has port 1 on VLAN 10 (192.168.10.1), port 2 on VLAN 20 (192.168.20.1) and port 3 on VLAN 30, the servers (192.168.30.1).

A trace shows both: the VLAN the packet is in at each switch, and the route the router takes.

```ncl sample=company
pixelcake> trace Web-ERP from PC-Sales
Tracing route to Web-ERP (192.168.30.30) from PC-Sales:
  1  ○ PC-Sales (PC)
  2  ○ SW-Offices (Switch)  — VLAN 10
  3  ○ SW-Core (Switch)  — VLAN 10
  4  ○ Router-Core (Router)  — routed: 192.168.30.0/24 is on port 3
  5  ○ SW-Servers (Switch)  — VLAN 30
  6  ● Web-ERP (Server)
Trace complete: destination reached.
```

The addresses of the ports of a router are explained in [Addresses and gateways](addresses.md#router-ports).

### One cable for every VLAN: the router on a stick {#router-on-a-stick}

Router-Core has a port, and a cable, for each of its three VLANs. One cable can serve them all: the cable from a port of the router to a trunk of the switch, with one sub-interface for each VLAN on that port. A sub-interface is named after its VLAN, `1.10` for VLAN 10 on port 1, and has an address of its own, the gateway of the devices of its VLAN. A frame that reaches the port tagged with a VLAN goes to the sub-interface of that VLAN; a frame with no tag goes to the address of the port itself. What a sub-interface sends leaves the port with the tag of its VLAN. The sub-interfaces of a port are made in the window of the router, or of a firewall, under the port, in “Sub-interfaces” ([Ports and network cards](ports-and-cards.md#subinterfaces)), or in the terminal with `interface 1.10 ip <address>` ([reference](../terminal/interfaces-and-vlans.md#subinterfaces)).

The small network of this example has a router, R-1, and a switch, SW-1, joined by one cable from port 1 of R-1 to port 24 of SW-1, a trunk for every VLAN. PC-1 and PC-2 are in VLAN 10 and take their address from the DHCP server of sub-interface 1.10; PC-3 is in VLAN 20, Server-1 in VLAN 30. Port 1 also has an address of its own, 192.168.1.1, the network SW-1 is managed from; port 2 goes to the Internet. `show interfaces` lists each sub-interface under its port, with `via port 1` in the column of the cable:

```ncl fixture=building-router-on-a-stick
pixelcake> show interfaces R-1
IFACE      KIND   STATE   IP               VLAN       MODE-ZONE  LINK
1          port   up      192.168.1.1      -          -          SW-1 (port 24)
1.10       sub    up      192.168.10.1     10         -          via port 1
1.20       sub    up      192.168.20.1     20         -          via port 1
1.30       sub    up      192.168.30.1     30         -          via port 1
2          port   up      203.0.113.2      -          -          Internet (eth0)
3          port   up      -                -          -          -
4          port   up      -                -          -          -
pixelcake> trace Server-1 from PC-1
Tracing route to Server-1 (192.168.30.10) from PC-1:
  1  ○ PC-1 (PC)
  2  ○ SW-1 (Switch)  — VLAN 10
  3  ○ R-1 (Router)  — routed: 192.168.30.0/24 is on port 1.30
  4  ○ SW-1 (Switch)  — VLAN 30
  5  ● Server-1 (Server)
Trace complete: destination reached.
```

The packet crosses SW-1 twice, by the same cable: up to the router in VLAN 10, back down in VLAN 30. Two things often go wrong. The first is a VLAN with no sub-interface: the router drops what comes to it tagged with that VLAN.

```ncl continue
pixelcake> remove interface 1.20 from R-1
port 1.20 on R-1 removed
pixelcake> ping Server-1 from PC-3
Pinging Server-1 (192.168.30.10) from PC-3...
Ping failed (blocked): request: R-1 has no sub-interface for VLAN 20 on port 1
  dropped at: R-1
pixelcake> interface 1.20 ip 192.168.20.1/24 on R-1
port 1.20 on R-1: 192.168.20.1 / 255.255.255.0
  port 1.20 on R-1 is new: VLAN 20 on port 1, its frames leave the port tagged
```

The first setting of a sub-interface that is not there makes it, as the last line says.

The second is a trunk that does not carry a VLAN of the router. Here the request of PC-3 reaches R-1, which has a way to Server-1, but the switch refuses the frame R-1 sends down in VLAN 30. The router then sends an error back to PC-3, and the ping prints it first ([what a failed ping prints](../terminal/asking.md#ping)):

```ncl continue
pixelcake> interface 24 trunk 10,20 on SW-1
port 24 on SW-1 is now a trunk carrying VLANs [10,20]
pixelcake> ping Server-1 from PC-3
Pinging Server-1 (192.168.30.10) from PC-3...
Reply from 192.168.20.1: Destination host unreachable.
Ping failed (blocked): request: port 24 on SW-1 is a trunk carrying VLANs [10,20]: VLAN 30 is not carried
  dropped at: SW-1
pixelcake> interface 24 trunk all on SW-1
port 24 on SW-1 is now a trunk carrying every VLAN
```

The native VLAN matters here as well. The router reads an untagged frame as traffic of port 1, never of a sub-interface. If the trunk of SW-1 sends VLAN 30 untagged, the frames of Server-1 arrive on port 1, whose address is not their gateway, and the terminal warns that sub-interface 1.30 no longer gets them:

```ncl continue
pixelcake> interface 24 native 30 on SW-1
port 24 on SW-1: native VLAN is now 30
  warning: VLAN 30 now reaches R-1 untagged, on the address of port 1: sub-interface 1.30 no longer gets it
pixelcake> ping PC-3 from Server-1
Pinging PC-3 (192.168.20.10) from Server-1...
Ping failed (blocked): request: Server-1 uses gateway 192.168.30.1, but R-1 port 1 is 192.168.1.1, outside its network 192.168.30.0
  dropped at: Server-1
pixelcake> interface 24 native none on SW-1
port 24 on SW-1: native VLAN is now 1 (the default)
```

The port of a firewall takes sub-interfaces in the same way, each with its own security zone. A sub-interface cannot share a network with another interface of its device: an address that would put it on the network of a port, a card or another sub-interface is refused, in the window as in the terminal.

## The VLANs a device knows {#device-vlans}

Besides the VLAN of each port, a device has a list of VLANs of its own, in the VLAN group of the “General” tab of its window:

- on a switch, it is the VLANs the switch knows: frames of any other VLAN are dropped. An empty list means all of them;
- on any other device, it is the VLANs its interface accepts tagged, on a trunk port. An empty list means untagged traffic only. A device that declares VLANs must be connected to a port of one of them.

Most drawings never need it: the VLAN of the ports is enough. A router that serves several VLANs on one port does it with sub-interfaces ([above](#router-on-a-stick)), which give it an address in each. In the terminal the list is changed with `add vlan` and `remove vlan` ([reference](../terminal/interfaces-and-vlans.md#device-vlans)).

## Names for VLANs {#names}

A VLAN can be given a name, once for the whole project. In Settings → Network, under “Project VLANs”, the table lists the VLANs the board uses: type a name next to each, or add another with “Add VLAN”, then save. The name then appears next to the number wherever the window of a switch or of a port shows it, as `VLAN 10 “Offices”`. The terminal and the reasons of the engine keep the numbers.

The sample networks bring the names of their VLANs with them.

## In the terminal {#in-the-terminal}

| To | Type |
|---|---|
| see every VLAN and where it is | `show vlans` |
| see the ports of a switch, with the VLAN of each | `show interfaces SW-Offices` |
| put a port in a VLAN | `interface 3 access 10 on SW-Offices` |
| make a port a trunk | `interface 8 trunk 10,20 on SW-Offices` |
| choose the native VLAN of a trunk | `interface 8 native 10 on SW-Offices` |
| give a port back its default | `interface 3 default on SW-Offices` |
| give a router port a sub-interface | `interface 1.10 ip 192.168.10.1/24 on R-1` |
| take a sub-interface away | `remove interface 1.10 from R-1` |

Every command, with its options and more examples, is in [Interfaces and VLANs](../terminal/interfaces-and-vlans.md).

## Limits {#limits}

> [!LIMITS]
> - Only a router or a firewall routes between VLANs, by a port in each VLAN or by a sub-interface for each on one port. A switch does not route: a layer 3 switch, with an address in each of its VLANs, is not modelled.
> - A sub-interface is numbered by its VLAN: port 1.10 is VLAN 10, and a sub-interface numbered 1.100 for VLAN 10 cannot be made. A cable is attached to the port, never to a sub-interface. Sub-interfaces count on routers and firewalls only.
> - The native VLAN is chosen on the trunks of switches only. On a port of a router or of a firewall an untagged frame belongs to the address of the port itself: there is no native VLAN to choose there.
> - [Spanning tree](spanning-tree.md) is one tree for all the VLANs, with no tree for each VLAN: a VLAN carried only by a cable that is blocked is cut off, and the answer says so.
> - There is no MAC learning, no VTP or GVRP, no voice VLAN, no private VLAN and no double tagging.
