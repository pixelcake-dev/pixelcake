# NCL — Network Command Language v0.8

**NCL (Network Command Language)** is a vendor-neutral command language in
semi-natural English. Cisco, Juniper and Mikrotik each speak their own
dialect; NCL aims to be the esperanto: one open, cross-vendor way to express
network diagnostics, inspection and configuration. No IOS/JunOS syntax: plain
verbs, optional prepositions, case-insensitive. Device names may be
multi-word and are resolved fuzzily ("did you mean…?" on miss); an IP address
is accepted anywhere a device is expected, and a host name wherever a
question has a target.

This document is the **source of the spec**. In the app, `help` in the
terminal lists the same commands, and so does Help → Terminal commands
(Aiuto → Comandi del terminale with the interface in Italian).
The language is versioned independently of the app; until v1.0 canonical
forms are stable but aliases and output formats may still be refined between
minor versions.

The interface of the app is in Italian and in English; the terminal speaks
English in both. A sample network names its devices in the language the
interface has when it is loaded: the sessions of this document were recorded
on the samples loaded in English. The sessions that show the whole output of
every command (DHCP, DNS) are fenced as ```` ```ncl sample=company ````: the
tests run them, as they run every example of the documentation
(`frontend/src/docs/docs.examples.test.ts`), and they print exactly what is
shown. The other sessions show only the lines that matter.

The documentation of the app explains the language command by command, with
examples: https://app.pixelcake.dev/docs/terminal/ (source in
`documentation/`). This document stays its specification.

**New in v0.8:** a real traceroute, what a failed ping tells, and routers on a
stick. `traceroute` (and `tracert`) is no longer `trace`: it sends echo
requests with a time to live of 1, 2, 3…, and lists the routers that answer,
each with the address of the interface the probe came in by (as the sender
sees it: behind a NAT device, the translated one) and the time of its round
trip; the Internet symbol is one hop with no address and no time, `!N` and
`!H` mark a router that answers network or host unreachable, and a firewall
or the Internet that drops the probe in silence ends the list after one line
of `* * *`. `trace` stays what it was. A ping that fails now says,
before its usual lines, what the computer that pinged would see: the ICMP
error a router sent back (`Destination net unreachable.`, `Destination host
unreachable.`, `TTL expired in transit.`) or `Request timed out.`; nothing for
a ping dropped on the sender's own network before any router, firewall, or
Internet or Cloud symbol. A router or a firewall port takes sub-interfaces,
one for each VLAN, written `<port>.<vlan>` (`interface 1.10 ip 192.168.10.1/24
on R-1`): the first setting makes one, `add interface` and `remove interface`
make and take away. A forward may publish the address of one (`add forward web
from interface 1.30 to …`). A switch trunk has a native VLAN (`interface 24
native 99 on SW-1`). The `show` commands list the sub-interfaces, and `show
vlans` the native VLAN of a trunk that has not VLAN 1.

**New in v0.7:** spanning tree. A switch takes part in the tree unless it is
turned off on it, and a bridge priority decides which switch is the root
(`spanning-tree on|off|priority <n> [on] <switch>`). `show spanning-tree`
prints the tree: the root of each connected part of the drawing, and for each
switch its priority, its address, the cost of its way to the root, its root
port, and the role and the state of each of its ports. A port that the tree
blocks carries no traffic, so in a ring of switches one cable stays idle, and
a drawing with failures has the tree it would have then. A loop with no switch
to break it is a broadcast storm, and says so. `show config` of a switch says
whether it takes part, with its mode, its priority and its address.

**New in v0.6:** time. `ping` prints the time of the exchange worked out
from its path: the cables it goes along, each with its medium and its length
or a delay written by hand, and the devices it crosses (see *Time* below).
`link <A> to <B>` sets the medium, the length and the delay of the cable
between two devices; `show connections` prints them, with the time of each
link one way.

**Also new in v0.6:** failures from the terminal. `fail <device>` takes a device
down, `fail link <A> to <B>` cuts the cable between two devices, `repair`
puts them back (`repair all`: everything), `show failures` lists what is down
and what it stops on the rest of the network. They act on the failures of
presentation mode, and only there.

**New in v0.5:** DNS. A host name works as the target of `ping`, `trace`,
`browse`, `mail` and `download`: the source asks its DNS server first, and
the lookup is shown before the flow. `resolve <name>` does the lookup alone.
A server keeps records (`add record`, `remove record`), a network card names
the server it asks (`interface <name> dns`), a pool hands one out
(`pool … dns <address>`), `show dns`. `dns` is a service for rules, forwards
and `trace … as dns`.

**New in v0.4:** DHCP. A network card takes its address from a server
(`interface <name> dhcp`), an interface hands out a range of addresses
(`interface <n> pool`), `show dhcp`. The `show` commands tell a leased
address from one written by hand.

**New in v0.3:** address translation. Source NAT on an interface
(`interface <n> nat`), port forwards (`add forward`, `remove forward`),
`show nat`. The Internet symbol no longer carries private addresses, so a
network needs them to reach it and to be reached from it.

**New in v0.2:** static routes, firewall rules, per-interface settings
(address, VLAN, security zone), whole exchanges (`browse`, `mail`,
`download`) and `trace … as <service>`.

## Principles

1. **Verb first**: `ping`, `trace`, `show`, `set`, `add`, `connect`, `use`…
2. **Prepositions are optional noise** where unambiguous: `show config of Switch-1` ≡ `show config Switch-1`.
3. **Role keywords** (`from`, `to`, `of`, `on`, `via`) split multi-word device names: `ping PC Sales 1 from Core Switch HQ`.
4. **Context**: `use <device>` enters a device context (prompt becomes `PC-1>`); `from` and `on` are then implied. `exit` leaves.
5. **Vendor-neutral vocabulary**: `show neighbors` not `show cdp neighbors`; `interface 3 down` not `no shutdown`; `add route` not `ip route`. **`interfaces` is THE standard unified term** — ports and NICs in one table.
6. **Tolerances are part of the spec**, not parser sugar: optional prepositions (`of`/`to`), dropped articles (`the`/`a`), `device`/`host` noise words, double-quoted names, IPs anywhere a device is expected, did-you-mean on unknown verbs and devices.
7. **Every refusal says what was expected.** A command that cannot be run answers with the form it should have had, or with the reason in the terms of the network (`PC-1 is a PC: routes belong on routers and firewalls`).

## Grammar (EBNF-like)

```
command       ::= diagnostic | inspection | configuration | session

diagnostic    ::= "ping" target ["from" device]
                | "trace" target ["from" device] ["as" service]
                | ("traceroute" | "tracert") target ["from" device]
                | ("browse" | "mail" | "download") target ["from" device]
                | "resolve" name ["from" device]
service       ::= "ping" | "web" | "email" | "dns"

inspection    ::= "show" show-target [["of"] device]
show-target   ::= "devices" | "interfaces" | "ports" | "vlans"
                | "connections" | "config" | "neighbors" | "ip"
                | "routes" | "rules" | "nat" | "dhcp" | "dns" | "failures"
                | "spanning-tree" | "stp" | "spanning" "tree"

configuration ::= set-cmd | vlan-cmd | link-cmd | iface-cmd | subif-cmd | route-cmd
                | rule-cmd | forward-cmd | record-cmd | failure-cmd | stp-cmd
set-cmd       ::= "set" ("ip" | "gateway" | "subnet" | "name")
                        ["of"] device ["to"] value
vlan-cmd      ::= "add" "vlan" number ["to"] device
                | "remove" "vlan" number "from" device
link-cmd      ::= "connect" device ["to"] device
                | "disconnect" device ["from"] device
                | "link" device ["to"] device link-setting {link-setting}
link-setting  ::= "medium" medium
                | "length" (number ("m" | "km") | "none")   (* 600 km, 80m *)
                | "delay" (number ["ms"] | "auto")          (* one way, written by hand *)
medium        ::= "copper" | "fibre" | "wifi" | "dsl" | "ftth" | "mobile"
                | "satellite" | "auto"

stp-cmd       ::= ("spanning-tree" | "stp" | "spanning" "tree")
                        ("on" | "off" | "priority" number) [["on"] device]
                                                       (* switches; priority: 0 to 61440, steps of 4096 *)

iface-cmd     ::= "interface" iface-id iface-setting [["on"] device]
iface-id      ::= number | number "." vlan | nic-name  (* port 3, eth0, sub-interface 1.10 *)
iface-setting ::= "up" | "down"
                | "ip" (ipv4 ["/" prefix] | "none")
                | "gateway" (ipv4 | "none")            (* network cards *)
                | "access" vlan                        (* switch ports *)
                | "trunk" (vlan {"," vlan} | "all")    (* switch ports *)
                | "default"                            (* switch ports: no VLAN of its own *)
                | "native" (vlan | "none")             (* switch trunks: the VLAN that crosses untagged *)
                | "zone" ("trust" | "untrust" | "dmz" | "none")   (* firewall ports *)
                | "nat" ["on" | "off" | "none"]           (* router/firewall ports *)
                | "dhcp" ["on" | "off" | "none"]          (* network cards *)
                | ["dhcp"] "pool" (ipv4 ["to"] ipv4 ["gateway" ipv4] ["dns" ipv4] | "none")
                                                          (* router/firewall ports, server cards *)
                | "dns" (ipv4 | "none")                   (* network cards *)

subif-cmd     ::= "add" "interface" number "." vlan [["on"] device]
                | "remove" "interface" number "." vlan [("from" | "on") device]
                                                          (* routers and firewalls; the settings
                                                             up|down, ip, zone, nat and pool also
                                                             make one: interface 1.10 ip … *)

route-cmd     ::= "add" ["backup"] "route" network "via" next-hop [["on"] device]
                | "remove" "route" network ["via" next-hop] [("from" | "on") device]
network       ::= ipv4 "/" prefix | "default"
next-hop      ::= ipv4 | device

rule-cmd      ::= "add" "rule" [position] ("allow" | "deny") [service | "any"]
                        "from" endpoint "to" endpoint ["on" device]
                | "remove" "rule" position [("from" | "on") device]
endpoint      ::= "any" | "trust" | "untrust" | "dmz" | ipv4 | network | device

forward-cmd   ::= "add" "forward" [service | "any"] "from" ["interface"] (number | number "." vlan)
                        "to" (ipv4 | device) ["on" device]
                | "remove" "forward" position [("from" | "on") device]

record-cmd    ::= "add" "record" name ["to"] (ipv4 | device) ["on" device]
                | "remove" "record" (position | name) [("from" | "on") device]

failure-cmd   ::= "fail" (device | link)
                | "repair" (device | link | "all")
link          ::= "link" device ("to" | "from") device ["by" ["port" | "interface"] iface-id]
                                                          (* simulated: presentation mode only *)

session       ::= "use" device | "exit" | "clear" | "help" [topic]

target        ::= device | ipv4 | name
device        ::= word { word } | '"' text '"'      (* multi-word, quotable *)
name          ::= label "." label { "." label }     (* www.company.example *)
```

In a device context (`use …`) the `["from" device]`, `[["of"] device]` and
`[["on"] device]` parts default to the context device. `show dhcp` and
`show dns` with no device, outside a context, are about the whole drawing.
Where a command ends with something that may be a device of several words
(the destination of a rule, the address of a forward or of a record), `on`
is what parts it from the device the command is for, and cannot be left
out: `["on" device]`.

## Commands

### Diagnostics (engine-backed, real evaluation — not animation)

| Command | Meaning |
|---|---|
| `ping <target> [from <device>]` | Echo semantics: BOTH directions evaluated (request + reply), round trip animated on the canvas. The time printed is that of the request on its path and of the reply on its own (see *Time*). |
| `trace <target> [from <device>] [as <service>]` | One way; prints every hop with what the device did (the VLAN, the route taken, the firewall decision) as the packet reaches it. `as web` / `as email` traces that service instead of a ping, which matters to firewall rules. |
| `traceroute <target> [from <device>]` | The routers on the way, as `traceroute -I` and `tracert` find them: echo requests with a time to live of 1, 2, 3…, up to 30 hops. Each router that forwards a probe takes one off; the one where it runs out answers "time exceeded", from the interface the probe came in by, and the line has its address and the round trip. Behind a NAT device the answer is translated on its way back, so the line shows the address the sender sees it come from (on the way to a server published by a port forward, the public address of the device that forwards), not the router's own. See *ICMP errors and traceroute*. Alias: `tracert`. |
| `browse <target> [from <device>]` | A whole web exchange: HTTP request, then the response. Aliases: `web`, `curl`. |
| `mail <target> [from <device>]` | An email: submitted to a mail server, fetched by the recipient (see *Email and flow models*). Alias: `email`. |
| `download <target> [from <device>]` | Download request, then the data. To a firewall a download is web traffic. Alias: `wget`. |
| `resolve <name> [from <device>]` | A DNS lookup alone: the server asked, the request and the reply, then the address the name stands for, or the reason there is none. Aliases: `lookup`, `nslookup`. |

`<target>` = device label, IP or host name. A device name stands for its primary address
(the first network card of an end device, leased or written by hand; the
management address of a router);
**an IP typed as target is the address aimed at**, so `ping 192.168.20.1`
reaches that interface of the router and not its main address. **A target
that is neither a device nor an address, and reads as a host name, is looked
up first** (see *DNS* below): the lookup is printed and animated before the
flow, and the flow then goes to the address found exactly as if it had been
typed. When the lookup fails the command stops there, with the reason. In
device context `from` is implied. Terminal output follows the packet
animation in real time.

#### How a packet is followed

At every device that handles the packet at layer 3:

1. **Routing.** The device looks the destination up in its routing table and
   takes the most specific entry:
   - *connected* — a network one of its addressed interfaces is in;
   - *static* — a route written on a router or firewall (`add route`);
   - *default* — the gateway of a network card on end devices, the device's
     `gateway` on routers.

   No entry → `blocked` (`no default gateway configured on PC-1`, `R1 has no
   route to 192.168.30.11`). `show routes <device>` prints this table.
2. **Filtering.** A firewall in transit applies its rules top to bottom: the
   first enabled rule whose service, source and destination match decides.
   When none matches, the zone policy decides: a new flow towards a more
   trusted zone is denied (`untrust→trust`, `untrust→dmz`, `dmz→trust`), the
   rest is allowed. The policy needs the zone of both sides: where a link is
   not attached to a port, or its port is in no zone, a firewall with an
   enabled rule blocks what no rule allows, and says why the zones could not
   decide (`firewall FW-1: no rule allows it, and the zone policy cannot
   decide: port 4 is in no zone`); with no rule switched on it allows, with a
   note. A firewall lets through the reply to a flow it allowed
   itself; to a firewall the request did not cross, a reply is a new flow.
   A router with rules (its access list) filters the same way, without
   zones; its list ends with an implicit deny: once it has an enabled rule,
   what no rule allows is blocked (`router R1: no rule allows it`). Traffic
   addressed to the firewall itself is not filtered.

   A router or a firewall may also change the addresses of the packet: see
   *Address translation* below. A firewall filters between the two changes,
   so its rules always name real addresses.
3. **Delivery.** The packet is carried to the next address — the destination,
   or the next hop — across switches, VLAN by VLAN, through whatever port and
   cable are up. The shortest way that works is taken, over the ports that
   spanning tree leaves open: a port that is down, or that the tree blocks, is
   gone round when the drawing offers another path (see *Spanning tree*).

until the destination answers, something drops the packet, or the packet
comes back to a router it already crossed (`routing loop`).

An address held by two devices that can meet is in conflict: a question to
it, or from it, ends at once (`address conflict: 192.168.1.10 is on both
Srv-1 and Srv-2, so the answer cannot be trusted`). A private address is not
in conflict with one on the other side of the Internet symbol; a lease never
is, as a DHCP server hands out only addresses that nobody it meets has.

Verdicts: `error` (an endpoint does not exist, has no usable address, or its
address is in conflict),
`unreachable` (no cables join the two devices), `blocked` (dropped on the
way: the reason names the device, the port, the route or the rule),
`success`.

#### ICMP errors and traceroute

A router or a firewall that cannot forward a packet tells its sender with an
ICMP error, from the address of the interface the packet came in by:

- **net unreachable** — it has no way on for the packet: no route, a route
  whose next hop is on none of its networks, or a way out by an interface that
  is switched off, has no cable, or whose line is down (its cables cut, the
  device at the other end down, or the interface there switched off);
- **host unreachable** — it forwarded the packet and the way after it fails:
  nobody has the address, a cable further on is cut, a VLAN does not match;
- **time exceeded** — the packet went round a routing loop until its time to
  live (64) ran out.

Nobody tells the sender of a packet that a firewall rule dropped it, that a
broadcast storm ate it, or that the Internet does not carry a private
address: those are silent. The error goes back as a reply to the packet would,
so a stateful firewall that saw the packet lets it through, and a NAT device
undoes its translation. No error is sent about an error.

`ping` prints what the sender sees before its usual lines: `Reply from
<address>: Destination net unreachable.` (also `host unreachable`, `TTL
expired in transit`), or `Request timed out.` when nothing came back. A packet
dropped on the sender's own network before any router, firewall, or Internet
or Cloud symbol (no gateway, no address, nobody answering on it, a switch that
stops it, a gateway that refuses the frame at its own port) gets no such line:
the computer finds that out by itself. The animation shows the error on its
way back.

The address in `Reply from <address>: …` and in each line of `traceroute` is
the one the sender sees the answer come from. It is the address of the
interface the packet came in by, unless a NAT device on the way back
translated the answer: on the way to a server published by a port forward,
the routers behind the device that forwards answer with its public address,
not with their own.

`traceroute` lists, for each time to live, who answered: a router (`R-1
(192.168.10.1)  0.12 ms`), the Internet symbol (one hop, no address, no
time: it stands for the routers of the providers, which are not drawn), or
nobody (`* * *`). It stops at the destination (`Traceroute complete`), at a
router that answers unreachable (`!N` or `!H` after the time), after one
`* * *` where the probe is dropped in silence (a real traceroute would print
them up to hop 30), or when it goes round a loop, once each router of it has
answered twice. The line is printed as the animated probe reaches the router.

#### Address translation (NAT)

**The Internet does not carry private addresses.** A Cloud symbol named
*Internet* refuses a packet whose source or destination is in a private
range (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`),
and the reason says which of the two and what should have translated it. A
packet that leaves the symbol for a private destination is refused the same
way, whoever sent it: an external device whose gateway is the symbol, or the
symbol itself. A Cloud symbol with any other name (a carrier's network, a
private line) carries whatever crosses it.

- **Source NAT** (`interface <n> nat`). A new flow a router or a firewall
  forwards out of a port with NAT leaves with the address of that port. The
  hop says `NAT: source 192.168.10.12 → 203.0.113.1`. The device remembers
  the flow: the reply comes back to that address and is sent on to the real
  sender (`NAT: destination 203.0.113.1 → 192.168.10.12 (reply to a
  translated flow)`). A reply is never translated as a flow of its own, and
  what the device sends itself is not translated.
- **Port forward** (`add forward`). A new flow addressed to a port of the
  device, for a service the device forwards from that port, is sent on to
  an address inside (`NAT: destination 203.0.113.1 → 172.16.0.10 (port
  forward 1)`). The answer leaves with the address that was asked. Forwards
  are read top to bottom: the first that matches is taken.
- **A firewall on the same device** sees the packet with the destination
  already translated and the source not yet: a rule for a published server
  names its address inside. A forward says where the traffic goes; a rule
  has to say that it may.

**Which address is aimed at.** A device given by name is aimed at its own
address. When that address is private and the Internet is in between, the
sender aims instead at the device's own public address, if it has one, else
at the address a forward publishes it at for that service, and a note says
so (`Customer-Portal is behind NAT: reached at 203.0.113.1, where FW-Edge
publishes it (port forward 1)`). An address that is typed is the address
aimed at, and nothing is tried in its place.

#### DHCP

A network card can take its address from a DHCP server instead of having one
written on it. The engine has no clock, so **a lease is not remembered: it is
worked out from the drawing**, the same way every time.

- **Client** (`interface <name> dhcp`). A network card of a device that does
  not route. While it is on DHCP the card keeps no address of its own.
- **Server** (`interface <n> pool <first> to <last>`). One pool per
  interface, for the network of that interface: a port of a router or of a
  firewall, or a card of a server. With the address the server hands out the
  mask of its interface and a gateway: the one written in the pool, else the
  address of the port itself on a router or firewall, else none (and the
  clients then talk inside their network only). While it has a pool, the
  interface keeps an address the pool fits: `ip` with one it no longer fits,
  and `ip none`, are refused until the pool is changed or taken away; so are
  `set ip` and `set subnet` on a server whose first card has the pool.
- **Who answers whom.** A card is served by a pool whose interface is on the
  same network: reached across switches and access points, VLAN by VLAN,
  through ports and cables that are up. A router does not pass the request on
  to another network. With two servers on one network the first in the
  drawing that has an address left answers, and a warning names them.
- **Which address.** Cards are served in the order of the drawing; each gets
  the lowest address of the range that nobody it meets has: not written by
  hand, nor leased already, on a device the pool meets in the sense of a
  conflict (a private address on the other side of the Internet symbol,
  behind another NAT, is in a network of its own), not the first or the last
  address of the network. So writing an address by hand inside a range moves
  the lease that had it.
- **A card that gets nothing has no address**, and a question from it or to it
  says why: `Laptop-1 has no address: no DHCP server answers on its
  network`, `… the pool of Router-Core port 2 is used up: 100 addresses, all
  taken`, `… interface eth0 has no cable attached`.

`show dhcp` lists pools, leases and the cards left without an address;
`show ip`, `show config`, `show devices`, `show neighbors` and
`show interfaces` mark an address that is leased with `dhcp`.

#### DNS

A name can stand for an address. The engine has no clock and no cache, so **a
name is looked up each time a question uses it**, and the lookup is a real
exchange that can fail like any other.

- **Records** (`add record <name> <address>`). A server keeps a list of
  names, each with one address. A name is a host name with at least one dot
  (`erp.company.example`); upper and lower case are the same. A server
  answers only for the names written on it.
- **Who asks whom** (`interface <name> dns <address>`). A network card names
  the DNS server it asks, by its address. A card on DHCP does not: it asks
  the server its pool hands out with the lease (`pool … dns <address>`), or
  nobody. A device asks through its first enabled card that names a server.
  A router, a firewall and a switch have no cards, and ask nobody.
- **A lookup is a round trip.** A request goes from the device to the address
  of its DNS server and the reply comes back, as the service `dns`. Both are
  followed like any other packet: VLANs, routes, firewall rules, NAT and
  simulated failures apply. A firewall rule or a port forward can name
  `dns`, and `any` covers it. Only when both arrive is the record read.
- **A lookup that fails says why**: `Remote-Customer has no DNS server: it
  cannot look up portal.company.example`; `PC-1 asks 8.8.8.8 for names, an
  address no device has`; the reason of the trace, with the leg it is about
  (`DNS request: firewall policy on FW-1: untrust → dmz denied`);
  `192.168.30.30 is Web-ERP, which is not a DNS server: it keeps no
  records`; `Srv-Auth has no record for intranet.company.example`.

`show dns` lists the records of every server and who asks whom; `show ip`
and `show config` write ` dns <address>` after the gateway of a card that
asks one. The simulation panel and the presentation choose devices from
menus, and do not use names.

#### Simulated failures

In presentation mode a device or a cable can be taken as broken ("what
happens if this goes down?"). The drawing is not changed, and the commands of
the terminal see the same failures for as long as the presentation lasts. The
terminal can make and mend them too: `fail`, `repair` and `show failures` act
on the very list the presentation keeps, so the board, the panel and the
terminal always agree. Nothing is saved and the drawing is not changed.

- `fail <device>` → `SW-Core is down`; `fail link <A> to <B>` → `link
  R-HQ–R-Branch is down` (`from` for `to` is accepted). The two ends may be
  named in either order, and the answer names them as typed. When several
  cables join the same two devices the command names none and lists how to
  say which, by an interface of the first device: `fail link A to B by 3`
  (`by port 3`, `by eth0`).
- `repair <device>`, `repair link <A> to <B> [by <interface>]` →
  `SW-Core is working again`; `repair all` puts back everything. A cable cut
  and a device down are two failures: repairing the device does not mend its
  cables.
- Taking down what is down, or repairing what is not, says so
  (`SW-Core is already down`, `SW-Core is not down`) and changes nothing.
  Inside `use <device>` the device may be left out.
- `show failures` lists what is down, then the effect on the rest of the
  network in the words of the presentation panel: of the exchanges between
  end devices that work with nothing broken, how many stop, how many take
  another path, how many do not change. The kind of exchange is the one the
  panel has chosen (ping unless changed).
- Outside presentation mode the three commands do nothing and answer in one
  line: failures are simulated in presentation mode, with the name of the
  button and of the menu entry that opens it.

```ncl sample=two-sites presentation
pixelcake> ping PC-Branch-1 from PC-HQ-1
Pinging PC-Branch-1 (192.168.2.11) from PC-HQ-1...
Reply from 192.168.2.11: hops=7 time=1.5ms
pixelcake> fail link R-HQ to R-Branch
link R-HQ–R-Branch is down
pixelcake> ping PC-Branch-1 from PC-HQ-1
Pinging PC-Branch-1 (192.168.2.11) from PC-HQ-1...
Reply from 192.168.2.11: hops=8 time=33ms
  note: request: R-HQ: the route 192.168.2.0/24 via 10.0.0.2 is unusable (link R-HQ–R-Branch is down), the route 192.168.2.0/24 via 10.0.1.2 is used instead
  note: reply: R-Branch: the route 192.168.1.0/24 via 10.0.0.1 is unusable (link R-Branch–R-HQ is down), the route 192.168.1.0/24 via 10.0.2.1 is used instead
pixelcake> fail R-Backup
R-Backup is down
pixelcake> ping PC-Branch-1 from PC-HQ-1
Pinging PC-Branch-1 (192.168.2.11) from PC-HQ-1...
Reply from 192.168.1.1: Destination net unreachable.
Ping failed (blocked): request: link R-HQ–R-Branch is down
  dropped at: R-HQ
pixelcake> show failures
FAILURES (2)
  R-Backup is down
  link R-HQ–R-Branch is down
On the rest of the network
  Ping between the 5 end devices: 20 exchanges that work without the failures.
  12 stop
  8 do not change
pixelcake> repair all
everything is working again
```

- A device that is down sends and takes nothing; a cable that is cut carries
  nothing: `SW-Core is down`, `link R-HQ–R-Branch is down`.
- Delivery goes round them when the drawing offers another path (a ring of
  switches, where the tree opens the port it had blocked; a second cable
  between two devices).
- A route whose interface has no working cable left (cut, the device at the
  other end down, or the interface at the other end switched off) is
  withdrawn, as a device does when it loses the carrier, and the next route
  for that destination is taken. Write a backup route after the main one (in the Inspector: a second
  row for the same network):

  ```text
  pixelcake> add route 192.168.2.0/24 via 10.0.0.2 on R-HQ
  pixelcake> add backup route 192.168.2.0/24 via 10.0.1.2 on R-HQ
  R-HQ: backup route to 192.168.2.0/24 via 10.0.1.2 added
    used when the interface of the route via 10.0.0.2 has no working link
  ```

  The trace then carries the note `R-HQ: the route 192.168.2.0/24 via
  10.0.0.2 is unusable (link R-HQ–R-Branch is down), the route
  192.168.2.0/24 via 10.0.1.2 is used instead`. The same holds for two
  default routes, and for a host with a gateway on each of two network cards.
- A network the device itself is attached to is not looked for elsewhere: the
  broken link is the answer.
- A next hop that dies behind a switch does not take the interface down: the
  route stays and the traffic is lost there, as with a plain static route.
- A lease does not change: a device keeps the address it had, even when it is
  its DHCP server that is down.
- A lookup is an exchange like any other: with the DNS server down, or the
  way to it cut, names find no address while the addresses still answer.

#### VLANs

- A switch port is an **access** port in one VLAN or a **trunk** carrying a
  list (no list: every VLAN). Frames stay in their VLAN inside the switch;
  they leave an access port untagged and a trunk tagged.
- A switch applies VLANs port by port **once any of its ports has a VLAN**:
  from then on the ports nobody touched are access ports in VLAN 1, as on
  real hardware. A switch with no VLAN on any port forwards frames as they
  are.
- Two access ports facing each other join their VLANs, as cabled. Untagged
  traffic on a trunk is in its **native VLAN**: VLAN 1, unless the port names
  another (`interface 24 native 99 on SW-1`). That VLAN crosses the cable
  untagged. When the two ends of a cable have different native VLANs, the
  untagged frames change VLAN, as on real switches, and the trace says so.
- A device's own VLAN list (`add vlan`): on a switch, the VLANs it knows
  (others are dropped; VLAN 1 always exists); on anything else, the VLANs its
  interfaces tag and accept on a trunk. A device that declares VLANs must sit
  on a port of one of them.
- A switch answers on its own address in VLAN 1.
- Routing between VLANs needs a router with a port in each, or one port with
  a **sub-interface** for each VLAN (a router on a stick, below).

#### Sub-interfaces (router on a stick)

A port of a router or a firewall may have sub-interfaces: logical interfaces
of one VLAN each, written `<port>.<vlan>` (`1.10`: VLAN 10 on port 1). The
port is cabled to a switch trunk.

- A frame that arrives tagged with VLAN 10 belongs to `1.10`; with no such
  sub-interface it is dropped (`R-1 has no sub-interface for VLAN 10 on port
  1`). An untagged frame belongs to the port itself, and is dropped when the
  port has no address.
- What `1.10` sends leaves the port tagged with VLAN 10. A sub-interface has
  an address, a state, NAT, a DHCP pool and, on a firewall, a zone, as a port
  has; it is a route, a gateway for its network, and the interface a forward
  can publish.
- A cable is never attached to a sub-interface: it is attached to the port.
  If the port is down, so are its sub-interfaces.
- A sub-interface cannot share a network with another interface of its
  router: the terminal refuses an address that puts a sub-interface on a
  network that overlaps that of a port, a card or another sub-interface of
  the device, whether it is typed on the sub-interface or on the port. An
  overlap between two ports is not checked, in the terminal as in the window.
- A native VLAN is not modelled on a router port: untagged frames belong to
  the port. A switch whose native VLAN is 10, facing a router with `1.10`,
  sends VLAN 10 untagged to the port, not to `1.10`.

#### Spanning tree

Switches joined in a ring would pass a frame round it for ever. Spanning tree
cuts every loop by blocking ports, and the terminal shows which ones. The
engine works the tree out as the standard protocol settles it, with no
messages to exchange and no time to settle: `show spanning-tree` prints the
result the moment the drawing changes.

- **One tree for all the VLANs.** The messages carry no VLAN, so the VLANs do
  not matter to the tree. The mode written on a switch (`STP`, `RSTP`,
  `PVST+`, `MST`) is kept and shown, and changes no answer.
- **Who takes part.** Every switch, unless spanning tree is turned off on it
  (`spanning-tree off on <switch>`; the mode and the priority are kept, and a
  switch that never had a setting is on). A switch with it off, an access point
  or a hub passes the messages on like any frame: the ports joined through it
  are on one shared segment. Routers, firewalls, the Internet symbol, load
  balancers and end devices carry no messages: a segment ends there, and a loop
  that goes through one of them is not a loop of the tree.
- **The root.** Each connected part of the drawing has one: the switch with the
  lowest priority, 0 to 61440 in steps of 4096 (32768 unless set), and between
  equal priorities the lowest address. Every switch has an address of its own,
  `show config` prints it.
- **The cost of a port** comes from the speed of its link, the lower of the
  speeds of the two ends (`auto` follows the other end, both `auto`: 1 Gbps):
  10 Mbps 2000000, 100 Mbps 200000, 1 Gbps 20000, 2.5 Gbps 8000, 10 Gbps 2000.
  A switch goes towards the root by the way that costs least.
- **Roles and states.** A port is the `root` port of its switch (its way to
  the root), or `designated` (it carries the traffic of its cable towards the
  root), and both forward. What is neither is blocked: `alternate` when another
  switch carries the cable, `backup` when another port of the same switch does.
  A blocked port neither sends nor receives data: a ping, a trace or an
  exchange goes round it, or says that the VLAN does not get through it.
- **Failures.** The tree is worked out again for the drawing with its failures:
  a switch that is down takes no part, a cable that is cut is no segment. With
  failures in presentation mode `show spanning-tree` is the tree of the drawing
  as it is now, and says which ports the failures opened. A real network takes
  some time to open them (less than a second with RSTP, 30 to 50 seconds with
  the classic protocol): the engine does not wait, and a trace that crosses one
  of them says so in a note.
- **A storm.** A loop that is left, with spanning tree turned off on at least
  one switch of it, is a broadcast storm in the VLANs that go round it. It takes
  down those VLANs on every switch its broadcasts reach, and that is the reason
  an answer gives: `loop without spanning tree: broadcast storm in VLAN 10 on
  SW-1, SW-2`. `show spanning-tree` lists the storms.
- **The priority.** `spanning-tree priority <n>` takes a multiple of 4096 from
  0 to 61440; any other number is refused, and the answer names the two
  allowed values nearest to it. The answer to every setting says what the tree
  is now: which switches are the roots, how many ports are blocked, and the
  storm, if turning spanning tree off left one. The commands act on switches
  only, and are an edit of the drawing like `interface … up`: they work in
  presentation mode too, on the drawing as it is, and outside it Ctrl + Z
  takes them back.

```ncl sample=two-sites
pixelcake> show spanning-tree on SW-Floor-2
SW-Floor-2 — priority 32768, MAC 02:00:00:00:00:03
  root SW-Core, cost 20000 through port 8
  PORT    TOWARDS              ROLE        STATE       COST
  port 1  PC-HQ-2 (eth0)       designated  forwarding  20000
  port 7  SW-Floor-1 (port 7)  alternate   blocked     20000
  port 8  SW-Core (port 7)     root        forwarding  20000
```

```ncl sample=two-sites
pixelcake> spanning-tree priority 5000 on SW-Floor-2
5000 is not a bridge priority: it is a multiple of 4096, from 0 to 61440
  the nearest are 4096 and 8192
pixelcake> spanning-tree priority 0 on SW-Floor-2
SW-Floor-2: bridge priority is now 0
  now: SW-Floor-2 and SW-Branch are the roots (was SW-Core and SW-Branch); 1 port is blocked
```

```ncl sample=two-sites presentation
pixelcake> fail SW-Core
SW-Core is down
pixelcake> show spanning-tree on SW-Floor-2
SW-Floor-2 — priority 32768, MAC 02:00:00:00:00:03
  root SW-Floor-1, cost 20000 through port 7
  PORT    TOWARDS              ROLE        STATE       COST
  port 1  PC-HQ-2 (eth0)       designated  forwarding  20000
  port 7  SW-Floor-1 (port 7)  root        forwarding  20000
  port 7 on SW-Floor-2 was blocked, and the failures opened it
```

#### Who forwards what

| Device | In transit |
|---|---|
| Router, firewall with interface addresses | routes by its table, never passes traffic inside one network |
| Switch, access point | bridges, VLAN by VLAN; a switch takes part in spanning tree |
| Router, firewall **without** interface addresses | transparent: lets traffic through (a firewall still applies its policy between the two ports); nothing is verified |
| Internet/Cloud symbol, load balancer | not simulated: assumed to let traffic through |
| PC, server and other end devices | nothing: an end device does not carry traffic for others |

#### Time

`ping` prints how long the exchange took: `Reply from 192.168.20.10: hops=5
time=0.44ms`. The time is worked out from the paths the engine found, never
measured, and it never changes a verdict: it is the one-way time of the
request on its path, plus the one-way time of the reply on its own path (the
two may differ), plus 0.1 ms for each of the two ends, once (the sender, to
send and to take the answer; the device asked, to answer; a device that
pings itself counts once). The one-way time of a path is the sum of:

- **each link crossed**: the time of its medium, plus 5 µs for every km of
  its length (light in copper and in fibre); or the delay written by hand on
  the link (`link … delay`, one way), which takes the place of both;
- **each device crossed**: a switch 0.01 ms, an access point 0.05 ms, a
  router 0.1 ms, a firewall 0.2 ms, a load balancer 0.1 ms; a Cloud symbol is
  the network it stands for: the one named Internet 10 ms, any other (a
  carrier's MPLS network, a private line) 4 ms.

| Medium | In NCL | One way |
|---|---|---|
| copper Ethernet | `copper` | the length only |
| optical fibre | `fibre` | the length only |
| Wi-Fi | `wifi` | 1.5 ms |
| DSL to the provider | `dsl` | 8 ms |
| fibre to the provider | `ftth` | 1.5 ms |
| mobile network 4G/5G | `mobile` | 15 ms |
| geostationary satellite | `satellite` | 280 ms |

A link with no medium set (`auto`) is `wifi` when one end is a laptop, a
smartphone or a tablet and the other an access point, and `copper` otherwise.
The type of a link (access, trunk, uplink, backbone, MPLS) says what it is
for, never what it is made of. Nothing varies: no jitter, no load, no queue;
every reply of a ping takes the same time. A time is written with two
decimals under 1 ms (`0.24ms`), with one up to 10 ms (`7.4ms`), whole from
there (`38ms`). The values are typical, not measured.

```ncl sample=two-sites lang=en
pixelcake> ping PC-Branch-1 from PC-HQ-1
Pinging PC-Branch-1 (192.168.2.11) from PC-HQ-1...
Reply from 192.168.2.11: hops=7 time=1.5ms
pixelcake> show connections of R-HQ
CONNECTIONS of R-HQ (3)
  R-HQ ↔ R-Branch  (backbone, 1 Gbps)  [port 2 ↔ port 2]  fibre, 80 km: 0.40ms
  R-HQ ↔ R-Backup  (uplink, 100 Mbps)  [port 3 ↔ port 1]  dsl: 8.0ms
  R-HQ ↔ SW-Core  (uplink, 1 Gbps)  [port 1 ↔ port 8]  copper, automatic: 0.00ms
pixelcake> link R-HQ to R-Branch delay 12 ms
R-HQ ↔ R-Branch: delay 12ms written by hand
  one way: 12ms (written by hand)
pixelcake> ping PC-Branch-1 from PC-HQ-1
Pinging PC-Branch-1 (192.168.2.11) from PC-HQ-1...
Reply from 192.168.2.11: hops=7 time=25ms
pixelcake> link R-HQ to R-Branch delay auto
R-HQ ↔ R-Branch: delay worked out
  one way: 0.40ms (fibre, 80 km)
pixelcake> interface 2 down on R-HQ
port 2 on R-HQ is now down
pixelcake> ping PC-Branch-1 from PC-HQ-1
Pinging PC-Branch-1 (192.168.2.11) from PC-HQ-1...
Reply from 192.168.2.11: hops=8 time=33ms
  note: reply: R-Branch: the route 192.168.1.0/24 via 10.0.0.1 is unusable (port 2 on R-HQ is disabled), the route 192.168.1.0/24 via 10.0.2.1 is used instead
```

**What is not verified says so.** The engine never turns an unchecked
condition into a silent success; it adds a note to the result instead:

- `link A–B has no port binding…: per-port rules skipped` — one end is not
  attached to an interface
- `Router-1 has no interface addresses: gateway and routing not verified` —
  the router's ports carry no IP (typically data from before ports could be
  addressed): it is assumed to pass the packet on
- `203.0.113.1 is not in the drawing: Internet assumed to take the traffic` —
  a gateway that belongs to the outside world, with an Internet symbol on
  that network
- `Internet is not simulated: traffic assumed to pass`
- `firewall FW-1 has no zone binding: allowed` — the firewall has no rule
  switched on, and the link is not attached to a zoned port
- `firewall FW-1: rule 2 names a zone and the link is not attached to a port:
  skipped`

### Inspection (read-only)

| Command | Meaning |
|---|---|
| `show devices` | All devices with type and IP (`(dhcp)` after an address that is leased) |
| `show interfaces [of] <device>` | **Unified interface table** — ports, their sub-interfaces (`1.10`, kind `sub`) and NICs in one view (the standard term), with the address and VLAN of each and the device it is connected to |
| `show ports [of] <device>` | Port table (status, mode, VLAN, zone, IP, link) — specialized ports-only view. A sub-interface is a line indented under its port |
| `show vlans` | Every VLAN with where it lives: the ports of the switches that apply VLANs, the sub-interfaces of the routers, and the devices that carry it in their own list. A trunk whose native VLAN is not 1 says so |
| `show connections [of <device>]` | Links, with the interface on each end: `[port 3 ↔ eth0]` (`?` for an end not attached to an interface), then the cable and its time one way: `fibre, 600 km: 3.0ms`, `copper, automatic: 0.00ms` (worked out), `…: 7.0ms written by hand` |
| `show config [of] <device>` | IP/subnet/gateway, location and note, VLANs, STP (on a switch: on or off, mode, priority, address), ports, NICs, number of routes and rules, NAT, DHCP, DNS |
| `show neighbors [of] <device>` | Directly connected devices |
| `show ip [of] <device>` | Compact addressing summary: primary ip/mask/gateway + each NIC + each addressed port. A card on DHCP shows its lease and the pool it comes from, or why it has none. A card that asks a DNS server shows which. An address in conflict ends it with `✗ address conflict: … is also on …` |
| `show routes [of] <device>` | The routing table exactly as the engine reads it: destination, next hop, interface it leaves from, kind. A route whose interface is down, whose line carries nothing (`no link`), or whose next hop is on none of the device's networks is flagged |
| `show rules [of] <device>` | The rules of a router or a firewall in order, then what decides when none matches |
| `show nat [of] <device>` | The interfaces that do source NAT with the address each gives, then the port forwards in order |
| `show dhcp [[of] <device>]` | The pools (range, gateway and DNS server handed out, how many addresses are leased and free), the leases (address, card, pool) and the cards left without an address, each with the reason. Of the whole drawing, or of what one device hands out and is given |
| `show failures` | What is down in presentation mode (`fail`, `repair`), and what it does to the rest of the network: how many exchanges between end devices stop, how many take another path, how many do not change. See *Simulated failures* |
| `show spanning-tree [[of] <switch>]` | The tree: the root of each connected part with its priority and address; for each switch its priority, address, cost to the root and root port; for each of its ports on a cable that is up, what is at the other end, the role (`root`, `designated`, `alternate`, `backup`), the state (`forwarding`, `blocked`) and the cost; the switches where it is turned off; the storms with their reason. With failures in presentation mode, the tree of the drawing as it is now, with the ports the failures opened marked. Also `show stp`, `show spanning tree`. See *Spanning tree* |
| `show dns [[of] <device>]` | Of the whole drawing: the records of every server, and every device that asks a DNS server, with the card it asks through. Of one device: its records if it is a server, and for each of its cards the server it asks, which device that is, and whether it came with the lease |

Aliases: `sh` → `show` · `ls`, `list` → `show devices` ·
`ipconfig`, `ifconfig` → `show ip`.

### Configuration (writes to the canvas, like any edit)

| Command | Meaning |
|---|---|
| `set ip [of] <device> [to] <ip>` | Also `set gateway …`, `set subnet …`, `set name …`. On a device with network cards these write the first one. On a router `set gateway` sets the default route. On a device whose first card is on DHCP, `set ip` takes the card off DHCP; mask and gateway come with the lease and are refused |
| `interface <id> up\|down [on] <device>` | Interface state — **canonical form**. `<id>` is a port number or the name of a network card (`eth0`). `enable\|disable port <n> on <device>` stays as an accepted variant |
| `interface <id> ip <address>[/<prefix>] [on] <device>` | Address of a router/firewall port or of a network card (`ip none` clears it). Without a prefix the mask already there is kept, else /24. An address written on a card that was on DHCP takes it off DHCP |
| `interface <name> gateway <address> [on] <device>` | Default gateway of a network card (`gateway none` clears it) |
| `interface <n> access <vlan> [on] <switch>` | The port becomes an access port in that VLAN |
| `interface <n> trunk <vlan,vlan,…>\|all [on] <switch>` | The port becomes a trunk for those VLANs (`all`, or no list: every VLAN) |
| `interface <n> default [on] <switch>` | The port has no VLAN of its own any more |
| `interface <n> native <vlan>\|none [on] <switch>` | The native VLAN of a trunk: the one whose frames cross the cable untagged (`none`, or 1: the default). Refused on an access port. The answer warns when the other end of the cable takes these frames elsewhere: a port of a switch, or of a device that works as one, that applies VLANs and puts untagged frames in another VLAN, or a port of a router or a firewall with a sub-interface for that VLAN: the sub-interface no longer gets them |
| `interface <n>.<vlan> <setting> [on] <router>` | A sub-interface of a router or firewall port: `up\|down`, `ip`, `zone`, `nat`, `pool` as on a port. The first setting makes it when the port is there; refused on switches and hosts. `gateway`, `dns`, `dhcp` and the VLAN settings are refused: it is one VLAN of its port |
| `add interface <n>.<vlan> [on] <router>` / `remove interface <n>.<vlan> from <router>` | Make a sub-interface with no address, or take it away (a forward that published it is named) |
| `interface <n> zone trust\|untrust\|dmz\|none [on] <firewall>` | Security zone of a firewall port |
| `interface <n> nat [on] <device>` / `interface <n> nat off [on] <device>` | Source NAT on a port of a router or firewall: what the device forwards out of it takes its address. `nat none` is the same as `nat off` |
| `interface <name> dhcp [on] <device>` / `interface <name> dhcp off [on] <device>` | A network card takes its address from the DHCP server of its network; the answer says which address it is leased, or why none. `dhcp off` leaves the card without an address (`dhcp none` is the same) |
| `interface <id> pool <first> to <last> [gateway <address>] [dns <address>] [on] <device>` | DHCP server on a port of a router or firewall, or on a card of a server: the range it hands out to its network, replacing the one it had, with the gateway and the DNS server it names. `pool none` stops it. `to` may be left out or written `-`; `interface <id> dhcp pool …` is an accepted variant |
| `interface <name> dns <address> [on] <device>` | The DNS server a network card asks (`dns none`: nobody). Refused on a card on DHCP, where it comes with the lease |
| `add route <network>\|default via <next hop> [on] <device>` | Static route on a router or firewall. The network is written `192.168.30.0/24`; the next hop is an address, or a device with an address on a network the two share. Adding a route to a network that has one replaces its next hop |
| `add backup route <network>\|default via <next hop> [on] <device>` | A second route to a network that has one. It is used when the interface of the first has no working link (a port switched off at either end, or a failure simulated in presentation mode). `show routes` marks it `backup` |
| `remove route <network>\|default [via <next hop>] [from] <device>` | Without `via`, every route to that network; with it, the one through that next hop |
| `add rule [<position>] allow\|deny [<service>\|any] from <source> to <destination> on <device>` | Rule of a router or a firewall, added last or at the given position. Source and destination are `any`, a zone, an address, a network, or a device (stored as its address). No service means any |
| `remove rule <n> [from] <device>` | |
| `add forward [<service>\|any] from interface <n> to <address> on <device>` | Port forward on a router or firewall: what arrives for the address of interface `<n>`, for the service, is sent on to the address, which may be given as a device. No service means any. `interface` may be left out. `<n>` may be a sub-interface (`1.30`) |
| `remove forward <n> [from] <device>` | |
| `add record <name> [to] <address> on <server>` | A name a server answers for as a DNS server. The address may be given as a device, and is stored as the address it has. A name that is already there takes the new address: one name, one address |
| `remove record <n>\|<name> [from] <server>` | By its place in the list, or by its name |
| `add vlan <id> [to] <device>` / `remove vlan <id> from <device>` | The VLAN list of a device (see *VLANs*) |
| `spanning-tree on\|off [on] <switch>` / `spanning-tree priority <n> [on] <switch>` | Whether a switch takes part in spanning tree (off keeps its mode and priority), and its bridge priority: 0 to 61440 in steps of 4096. The answer says what the tree is now. Also `stp …` and `spanning tree …`. See *Spanning tree* |
| `fail <device>` / `fail link <A> to <B> [by <interface>]` | Take a device down, or cut the cable between two devices, as a failure simulated in presentation mode (nothing is saved, the drawing is not changed). `by` names the cable when several join the same two devices |
| `repair <device>` / `repair link <A> to <B> [by <interface>]` / `repair all` | Put it back. See *Simulated failures* |
| `connect <A> [to] <B>` / `disconnect <A> [from] <B>` | Create/remove a link. `connect` attaches each end to the first free interface and says which: `connected A (port 3) ↔ B (eth0)`. On a firewall with security zones the end stays unattached: choose the port, and with it the zone, in the connection editor |
| `link <A> [to] <B> medium <medium> \| length <n> m\|km \| delay <n> ms` | The cable of the link between two devices, one setting or more in any order: what it is (`medium auto` works it out again), how long (`length none`: no length), and a one-way delay written by hand, which takes the place of the two (`delay auto` takes it away). The answer says the time of the link now. Two devices joined by more than one cable are set in the connection editor |

Values are validated before writing (`"999.1.2.3" is not a valid IPv4
address`, `"servers" is not a network: write it as 192.168.30.0/24, or
"default"`). Service names: `ping` (also `icmp`), `web` (`http`, `https`),
`email` (`mail`, `smtp`), `dns`; `allow`/`deny` may be written
`permit`/`block`.

### Session

| Command | Meaning |
|---|---|
| `use <device>` | Enter device context (`exit`/`quit` to leave); `from` and `on` implied |
| `clear` | Clear the screen (alias `cls`) |
| `help [topic]` | The reference, filterable by topic (alias `?`) |

## Email and flow models

The same engine that judges `ping`/`trace` evaluates the flow models —
`ping`, `web`, `download`, `email` — whether they are started from the
simulation panel or from the terminal (`ping`, `browse`, `download`, `mail`).
Each model is a plan of one or more legs, each traced hop-by-hop; the verdict
is `success` only when ALL legs pass, and evaluation stops at the first
failing leg. A reply goes back to the address the request came from.

An email is submitted and fetched, as in real networks: the sender submits
it to its mail server, and the recipient fetches it from its own, with a
request and the reply that brings the mail (a reply, so a firewall that saw
the request lets it in). Between two servers the mail is relayed, a push.
All legs are the service `email`. The servers depend on the configured
**email mode**:

- `internal` — for each end, the nearest internal mail server (hops from
  it); legs `SMTP submit`, `SMTP relay` (only when the two servers differ),
  `fetch request` + `fetch reply`. No mail server → error.
- `cloud` — the mailbox of a provider, beyond the nearest Internet symbol:
  an address of the outside that no device has (the highest free one of the
  public network next to the symbol, else of 192.0.2.0/24), which the symbol
  takes; a symbol with an address of its own is aimed at that address. With
  no Internet symbol drawn, the exit is a Cloud symbol or a device whose name
  has Internet, Cloud, WAN or ISP as a word of its own, at its own address.
  Legs `SMTP to cloud provider`, `cloud fetch request` + `cloud fetch reply`.
  No internet exit → error.
- `auto` (default) — prefers internal, falls back to cloud with a note
  (`no internal mail server: using cloud email via <exit>`).

A mail to a mail server is only submitted (and relayed to it), a mail from
one only fetched.

## Examples

On the bundled sample network (two subnets, one router):

```
pixelcake> ping Web-01 from PC-1
pixelcake> trace 192.168.20.20 from PC-2
pixelcake> show interfaces of Router-1
pixelcake> show routes of Router-1
pixelcake> use PC-1
PC-1> trace Mail-01
PC-1> browse Web-01
PC-1> exit
```

A VLAN, port by port:

```
pixelcake> interface 1 access 10 on SW-Office
port 1 on SW-Office is now an access port in VLAN 10
  SW-Office now applies VLANs port by port: the ports you did not set are in VLAN 1
pixelcake> ping PC-2 from PC-1
Pinging PC-2 (192.168.10.12) from PC-1...
Ping failed (blocked): request: VLAN 10 does not leave through port 2 on SW-Office: it is in the default VLAN 1
  dropped at: SW-Office
pixelcake> interface 2 access 10 on SW-Office
pixelcake> ping PC-2 from PC-1
Reply from 192.168.10.12: hops=3 time=0.22ms
```

A second router, and the route to what is behind it:

```
pixelcake> interface 3 ip 10.0.0.1/30 on Router-1
pixelcake> interface 1 ip 10.0.0.2/30 on Router-2
pixelcake> interface 2 ip 192.168.30.1/24 on Router-2
pixelcake> ping Branch-PC from PC-1
Reply from 192.168.10.1: Destination net unreachable.
Ping failed (blocked): request: Router-1 has no route to 192.168.30.11
pixelcake> add route 192.168.30.0/24 via 10.0.0.2 on Router-1
pixelcake> ping Branch-PC from PC-1
Request timed out.
Ping failed (blocked): reply: Router-2 has no route to 192.168.10.11
pixelcake> add route default via Router-1 on Router-2
Router-2: route to default via 10.0.0.1 added
  Router-1 → 10.0.0.1
pixelcake> trace Branch-PC from PC-1
  1  ○ PC-1 (PC)
  2  ○ SW-Office (Switch)
  3  ○ Router-1 (Router)  — routed: 192.168.30.0/24 via 10.0.0.2 (port 3)
  4  ○ Router-2 (Router)  — routed: 192.168.30.0/24 is on port 2
  5  ● Branch-PC (PC)
Trace complete: destination reached.
```

A firewall that publishes one service of one server:

```
pixelcake> interface 1 zone trust on FW-1
pixelcake> interface 2 zone untrust on FW-1
pixelcake> browse Web-01 from Ext
Browse failed (blocked): HTTP request: firewall policy on FW-1: untrust → trust denied
pixelcake> add rule allow web from untrust to Web-01 on FW-1
FW-1: rule 1 added — allow web from untrust to 192.168.20.10
  Web-01 → 192.168.20.10
pixelcake> browse Web-01 from Ext
  ✓ HTTP request: Ext → Web-01
  ✓ HTTP response: Web-01 → Ext
Page received from Web-01
pixelcake> ping Web-01 from Ext
Request timed out.
Ping failed (blocked): request: firewall FW-1: no rule matches, zone policy untrust → trust denied
```

DHCP on the same sample: the router hands out the offices and the Wi-Fi, and
the two laptops take their address from it.

```ncl sample=company lang=en
pixelcake> show dhcp
DHCP — 2 pools, 2 leases
POOLS
  Router-Core port 1     192.168.10.100 – 192.168.10.199  gateway 192.168.10.1  dns 192.168.30.10  0 leased, 100 free of 100
  Router-Core port 2     192.168.20.100 – 192.168.20.199  gateway 192.168.20.1  dns 192.168.30.10  2 leased, 98 free of 100
LEASES
  192.168.20.100   Laptop-1 eth0            from Router-Core port 2
  192.168.20.101   Laptop-2 eth0            from Router-Core port 2
  leases are worked out from the drawing: nothing is renewed, nothing is relayed to another network
pixelcake> show ip Laptop-1
Laptop-1 — addressing
  ip:       192.168.20.100 (dhcp)
  subnet:   255.255.255.0
  gateway:  192.168.20.1
  eth0: 192.168.20.100 / 255.255.255.0 gw 192.168.20.1 dns 192.168.30.10 (dhcp from Router-Core port 2)
pixelcake> interface eth0 dhcp on PC-Sales
interface eth0 on PC-Sales now takes its address from DHCP
  leased 192.168.10.100 / 255.255.255.0 gw 192.168.10.1 dns 192.168.30.10 by Router-Core port 1
pixelcake> ping Web-ERP from PC-Sales
Pinging Web-ERP (192.168.30.30) from PC-Sales...
Reply from 192.168.30.30: hops=6 time=0.46ms
pixelcake> interface 1 pool none on Router-Core
port 1 on Router-Core no longer hands out addresses
  without an address now: PC-Sales
pixelcake> ping Web-ERP from PC-Sales
Pinging Web-ERP (192.168.30.30) from PC-Sales...
Ping failed (error): request: PC-Sales has no address: no DHCP server answers on its network
pixelcake> interface 1 pool 192.168.10.100 to 192.168.10.149 dns 192.168.30.10 on Router-Core
port 1 on Router-Core now hands out 192.168.10.100 to 192.168.10.149: 50 addresses, gateway 192.168.10.1, DNS server 192.168.30.10
  leased now: PC-Sales 192.168.10.100
pixelcake> show dhcp Router-Core
DHCP of Router-Core
POOLS
  Router-Core port 1     192.168.10.100 – 192.168.10.149  gateway 192.168.10.1  dns 192.168.30.10  1 leased, 49 free of 50
  Router-Core port 2     192.168.20.100 – 192.168.20.199  gateway 192.168.20.1  dns 192.168.30.10  2 leased, 98 free of 100
LEASES
  192.168.10.100   PC-Sales eth0            from Router-Core port 1
  192.168.20.100   Laptop-1 eth0            from Router-Core port 2
  192.168.20.101   Laptop-2 eth0            from Router-Core port 2
  leases are worked out from the drawing: nothing is renewed, nothing is relayed to another network
```

DNS on the same sample: Srv-Auth knows the names of the inside, the offices
and the laptops ask it, and the customer outside has nobody to ask.

```ncl sample=company lang=en
pixelcake> show dns
DNS — 1 server, 3 records
RECORDS of Srv-Auth (192.168.30.10)
   1  erp.company.example              192.168.30.30
   2  mail.company.example             192.168.30.40
   3  portal.company.example           172.16.0.10
WHO ASKS WHOM
  PC-Accounts eth0         192.168.30.10
  PC-Sales eth0            192.168.30.10
  Printer eth0             192.168.30.10
  Laptop-1 eth0            192.168.30.10  (with its lease)
  Laptop-2 eth0            192.168.30.10  (with its lease)
  a name is looked up each time it is used: no cache, no second server, no forwarding to another server
pixelcake> resolve erp.company.example from PC-Sales
Looking up erp.company.example from PC-Sales (DNS server 192.168.30.10)...
  ✓ DNS request: PC-Sales → Srv-Auth
  ✓ DNS reply: Srv-Auth → PC-Sales
erp.company.example is 192.168.30.30 (answered by Srv-Auth)
pixelcake> ping erp.company.example from PC-Sales
Looking up erp.company.example from PC-Sales (DNS server 192.168.30.10)...
  ✓ DNS request: PC-Sales → Srv-Auth
  ✓ DNS reply: Srv-Auth → PC-Sales
erp.company.example is 192.168.30.30 (answered by Srv-Auth)
Pinging Web-ERP (192.168.30.30) from PC-Sales...
Reply from 192.168.30.30: hops=6 time=0.46ms
pixelcake> browse portal.company.example from Laptop-1
Looking up portal.company.example from Laptop-1 (DNS server 192.168.30.10)...
  ✓ DNS request: Laptop-1 → Srv-Auth
  ✓ DNS reply: Srv-Auth → Laptop-1
portal.company.example is 172.16.0.10 (answered by Srv-Auth)
Browsing Customer-Portal (172.16.0.10) from Laptop-1...
  ✓ HTTP request: Laptop-1 → Customer-Portal
  ✓ HTTP response: Customer-Portal → Laptop-1
Page received from Customer-Portal
  note: HTTP request: firewall FW-Edge: no rule matches, zone policy trust → dmz allowed
  note: HTTP response: firewall FW-Edge: no rule matches, zone policy dmz → trust allowed (reply to an allowed flow)
pixelcake> resolve intranet.company.example from PC-Sales
Looking up intranet.company.example from PC-Sales (DNS server 192.168.30.10)...
  ✓ DNS request: PC-Sales → Srv-Auth
  ✓ DNS reply: Srv-Auth → PC-Sales
Lookup failed: Srv-Auth has no record for intranet.company.example
pixelcake> add record intranet.company.example Web-ERP on Srv-Auth
Srv-Auth: record 4 added — intranet.company.example is 192.168.30.30
  Web-ERP → 192.168.30.30
pixelcake> resolve intranet.company.example from PC-Sales
Looking up intranet.company.example from PC-Sales (DNS server 192.168.30.10)...
  ✓ DNS request: PC-Sales → Srv-Auth
  ✓ DNS reply: Srv-Auth → PC-Sales
intranet.company.example is 192.168.30.30 (answered by Srv-Auth)
pixelcake> resolve portal.company.example from Remote-Customer
Looking up portal.company.example from Remote-Customer...
Lookup failed: Remote-Customer has no DNS server: it cannot look up portal.company.example
pixelcake> interface eth0 dns none on PC-Sales
interface eth0 on PC-Sales asks no DNS server now
pixelcake> ping erp.company.example from PC-Sales
Looking up erp.company.example from PC-Sales...
Lookup failed: PC-Sales has no DNS server: it cannot look up erp.company.example
pixelcake> show dns PC-Sales
DNS of PC-Sales
  eth0: asks nobody
  name a DNS server: interface eth0 dns <address> on PC-Sales
  a name is looked up each time it is used: no cache, no second server, no forwarding to another server
```

A firewall that does NAT towards the Internet (the sample of the welcome
screen):

```
pixelcake> show nat FW-Edge
NAT of FW-Edge
  interface 3   what leaves by it takes the address 203.0.113.1
FORWARDS (the first that matches is taken)
   1  web    from interface 3   (203.0.113.1) to 172.16.0.10
   2  email  from interface 3   (203.0.113.1) to 192.168.30.40
pixelcake> trace Remote-Customer from PC-Sales
  1  ○ PC-Sales (PC)
  2  ○ SW-Offices (Switch)  — VLAN 10
  3  ○ SW-Core (Switch)  — VLAN 10
  4  ○ Router-Core (Router)  — routed: default route via 10.0.0.2 (port 4)
  5  ○ FW-Edge (Firewall)  — routed: 203.0.113.0/24 is on port 3; firewall FW-Edge: no rule matches, zone policy trust → untrust allowed; NAT: source 192.168.10.12 → 203.0.113.1
  6  ○ Internet (Cloud)  — Internet is not simulated: traffic assumed to pass
  7  ● Remote-Customer (PC)
Trace complete: destination reached.
pixelcake> browse Customer-Portal from Remote-Customer
Browsing Customer-Portal (203.0.113.1) from Remote-Customer...
  ✓ HTTP request: Remote-Customer → Customer-Portal
  ✓ HTTP response: Customer-Portal → Remote-Customer
Page received from Customer-Portal
  note: HTTP request: Customer-Portal is behind NAT: reached at 203.0.113.1, where FW-Edge publishes it (port forward 1)
pixelcake> ping Customer-Portal from Remote-Customer
Request timed out.
Ping failed (blocked): request: Internet does not carry private addresses: 172.16.0.10 is not reachable from outside: no port forward publishes it for ping
pixelcake> interface 3 nat off on FW-Edge
port 3 on FW-Edge no longer does NAT: what leaves by it keeps its own address
pixelcake> ping Remote-Customer from PC-Sales
Request timed out.
Ping failed (blocked): request: Internet does not carry private addresses: 192.168.10.12 has to be translated before it goes out, and NAT is off on port 3 on FW-Edge
pixelcake> interface 3 nat on FW-Edge
port 3 on FW-Edge now does NAT: what leaves by it takes the address 203.0.113.1
pixelcake> add forward web from interface 3 to Customer-Portal on FW-Edge
FW-Edge already has it: forward 1
pixelcake> remove forward 2 from FW-Edge
FW-Edge: forward 2 removed — forward email from interface 3 to 192.168.30.40
```

A router on a stick, and a traceroute through it (the network of the
documentation: one trunk to a router with a sub-interface for each VLAN):

```ncl fixture=building-router-on-a-stick
pixelcake> show interfaces of R-1
IFACE      KIND   STATE   IP               VLAN       MODE-ZONE  LINK
1          port   up      192.168.1.1      -          -          SW-1 (port 24)
1.10       sub    up      192.168.10.1     10         -          via port 1
1.20       sub    up      192.168.20.1     20         -          via port 1
1.30       sub    up      192.168.30.1     30         -          via port 1
2          port   up      203.0.113.2      -          -          Internet (eth0)
3          port   up      -                -          -          -
4          port   up      -                -          -          -
pixelcake> traceroute Server-1 from PC-3
Traceroute to Server-1 (192.168.30.10) from PC-3, 30 hops max:
  1  R-1 (192.168.20.1)  0.12 ms
  2  Server-1 (192.168.30.10)  0.44 ms
Traceroute complete: destination reached.
pixelcake> add interface 1.40 on R-1
port 1.40 on R-1 created: VLAN 40 on port 1
  it has no address yet: interface 1.40 ip <address>/<prefix> on R-1
pixelcake> interface 1.40 ip 192.168.30.77/24 on R-1
192.168.30.0/24 overlaps port 1.30 (192.168.30.0/24): two interfaces of one device cannot share a network
pixelcake> interface 5 native 20 on SW-1
port 5 on SW-1 is an access port: a native VLAN is the VLAN a trunk carries untagged
  make it a trunk first: interface 5 trunk <vlans>|all on SW-1
pixelcake> remove interface 1.40 from R-1
port 1.40 on R-1 removed
```

What a ping and a traceroute say when the host does not answer:

```ncl fixture=building-router-on-a-stick
pixelcake> interface eth0 down on Server-1
interface eth0 on Server-1 is now down
pixelcake> ping Server-1 from PC-3
Pinging Server-1 (192.168.30.10) from PC-3...
Reply from 192.168.20.1: Destination host unreachable.
Ping failed (blocked): request: interface eth0 on Server-1 is disabled
  dropped at: Server-1
pixelcake> traceroute Server-1 from PC-3
Traceroute to Server-1 (192.168.30.10) from PC-3, 30 hops max:
  1  R-1 (192.168.20.1)  0.12 ms !H
Traceroute stopped: interface eth0 on Server-1 is disabled
```

## Design notes

- The engine consumes only data the drawing holds; every field it reads
  (addresses, routes, VLANs, port state, zones, rules, the interface
  bindings, the pools and the cards on DHCP, the records and the DNS server
  of each card, the medium, the length and the delay of each link) is in the
  project file and in the YAML export. A lease is
  not in any file, and neither is the address a name resolved to: both are
  worked out again from the drawing.
- Every link end is attached to one interface of its device: a port
  (`sourcePort`/`targetPort`) or a NIC (`sourceNic`/`targetNic`). New links
  take the first free interface; drawings saved before bindings existed are
  attached the same way when they are opened. An end that cannot be attached
  (no free interface, or a firewall with security zones, where the port is
  the user's choice) skips per-port rules and says so in the trace notes.
- Configuration commands go through the same store actions as graphical
  edits, so they are kept like any other edit (in the browser at once, in
  the project file at the next save) and are consistent with the Inspector.
- Nothing saved before routing existed stops working: a router whose ports
  carry no address still lets traffic through, with a note.

## Not simulated

ARP and MAC tables, dynamic routing, gateway redundancy (a host has one
gateway per network card), TCP/UDP ports beyond the four services. Of
sub-interfaces: a native VLAN on a router port, sub-interfaces on a switch (a
switch has trunks), a cable attached to one (it is attached to the port),
encapsulations other than a VLAN tag (QinQ), and the layer-3 switch with VLAN
interfaces. Of ICMP: errors other than net unreachable, host unreachable and
time exceeded (no redirects, no "packet too big"), the rate limits routers put
on them, a time to live other than 64, and the answer of a router that is not
on the way back (a traceroute is ICMP only: no UDP probes, no TCP). A real
traceroute goes on printing `* * *` up to hop 30; ours prints it once and
stops where the probe, or the reply of the destination, is dropped and no
error comes back. A router whose time exceeded is lost on its way back gives a
line of `* * *` too, but the list goes on. Of time: bandwidth (a link has a
delay, not a speed: a large download takes as long as a ping), queues and
congestion, jitter and loss; the times of the media and of the devices are
typical values, not measured ones.

Of NAT: port numbers (a forward is a service on an interface, and two flows
never compete for a translation), a server reached from inside at its
published address is not treated apart, and a device behind two layers of
NAT is found by name only through the first.

Of email: the protocols (SMTP, IMAP, POP3) and their ports, queues and
mailboxes; every leg is the service `email`. A cloud provider is not in the
drawing: its mailbox is taken to be beyond the Internet symbol.

Of DHCP: relay (a server giving addresses to another network through a
router), reservations (the same address always to the same card), lease
times and renewal, a router or a firewall port that takes its own address
from DHCP. A lease is a function of the drawing, so there is no `renew`.

Of DNS: a second DNS server to fall back on (a card names one), forwarders
and recursion (a server answers only for its own records, and never asks
another; a public DNS server outside the drawing is nobody), reverse lookup,
cache and TTL (every question that uses a name looks it up again), wildcards
and aliases. A device with no network card asks nobody.

Of spanning tree: the exchange of messages and the time it takes to settle
(the tree is there at once, and a trace says how long a real network would
take), a tree for each VLAN or for groups of VLANs (the mode `PVST+` or
`MST` is kept but the tree is one), the priority of a single port, edge ports
and the protections that turn a port off, links bundled into one, and a
switch that learns addresses (a blocked port is the only thing that changes
where a frame goes).

## Language roadmap

The spec will grow with the engine's capabilities; every extension keeps the
principles above (verb-first, optional prepositions, neutral vocabulary):

- **More services** — `ssh`, and rules by port number
