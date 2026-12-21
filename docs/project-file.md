# PixelCake project file, versions 1 and 2

A PixelCake project is saved as a single JSON file with the extension
`.pixelcake.json`. The file is UTF-8, pretty-printed with two spaces, and ends
with a newline. It holds the whole project: its canvases with their devices
and connections, the project-wide network settings and the custom templates
the project may use.

There are two versions. A project is written as version 2 only when the
drawing uses something a version 1 reader would get wrong (sub-interfaces on a
router or a firewall, a native VLAN other than 1 on the trunk of a switch or
of another device that bridges, a port forward with a `vlan`; see
[Versioning](#versioning)); every other project is written as version 1, so
the applications that only know version 1 still open it. The application
reads both.

The reference implementation is `frontend/src/utils/projectFile.ts`
(`serializeProject`, `parseProjectFile`); the TypeScript types are in
`frontend/src/types/project.ts` and `frontend/src/types/network.ts`.

## Example

```json
{
  "format": "pixelcake-project",
  "version": 1,
  "name": "Sede Milano",
  "description": "",
  "savedAt": "2026-11-11T12:00:00.000Z",
  "settings": {
    "ipClass": "192.168.1.0",
    "subnet": "255.255.255.0",
    "gateway": "192.168.1.1",
    "emailMode": "auto"
  },
  "activeCanvasId": "canvas-1",
  "canvases": [
    {
      "id": "canvas-1",
      "name": "Canvas 1",
      "devices": [
        {
          "id": "dev-0",
          "type": "Switch",
          "templateId": "tpl-switch",
          "label": "SW-1",
          "ip": "192.168.1.2",
          "subnet": "255.255.255.0",
          "gateway": "192.168.1.1",
          "position": { "x": 200, "y": 120 },
          "stp": { "enabled": true, "mode": "RSTP", "priority": 4096 },
          "mac": "02:00:00:00:00:01",
          "portCount": 2,
          "ports": [
            { "id": 1, "enabled": true, "vlan": 10, "portType": "access" },
            { "id": 2, "enabled": true }
          ]
        },
        {
          "id": "dev-1",
          "type": "PC",
          "templateId": "tpl-pc",
          "label": "PC-1",
          "ip": "192.168.1.10",
          "subnet": "255.255.255.0",
          "gateway": "192.168.1.1",
          "position": { "x": 80, "y": 300 },
          "nics": [
            {
              "id": "nic-1",
              "name": "eth0",
              "enabled": true,
              "speed": "auto",
              "ip": "192.168.1.10",
              "subnet": "255.255.255.0",
              "gateway": "192.168.1.1"
            }
          ]
        }
      ],
      "connections": [
        {
          "id": "conn-0",
          "source": "dev-1",
          "target": "dev-0",
          "sourceNic": "nic-1",
          "targetPort": 1,
          "type": "access"
        }
      ],
      "viewport": { "x": 0, "y": 0, "zoom": 1 },
      "deviceCounter": 2,
      "connectionCounter": 1
    }
  ],
  "templates": { "devices": [], "connections": [] }
}
```

## Top level

| Field | Type | Meaning |
|-------|------|---------|
| `format` | string | Always `"pixelcake-project"`. |
| `version` | integer | Version of this format: `1`, or `2` when the drawing uses sub-interfaces, a native VLAN other than 1 or a port forward with a `vlan`. This document describes both. |
| `name` | string | Project name. |
| `description` | string | Free text, may be empty. |
| `savedAt` | string | When the file was written, ISO 8601 in UTC. Informational. |
| `settings` | object | Project-wide network settings, see below. |
| `activeCanvasId` | string | `id` of the canvas shown when the project is opened. |
| `canvases` | array | One or more canvases, in display order. |
| `templates` | object | Custom templates, see below. |

### `settings`

| Field | Type | Meaning |
|-------|------|---------|
| `ipClass` | string | Network address new devices are numbered in, e.g. `"192.168.1.0"`. |
| `subnet` | string | Default subnet mask. |
| `gateway` | string | Default gateway. |
| `dns` | string | Optional. Address of the DNS server written on the card of a new end device. Without it a new card names no DNS server. |
| `emailMode` | `"auto"` \| `"internal"` \| `"cloud"` | Optional. How the email flow of the simulation is routed; a missing value means `"auto"`. |
| `vlans` | array | Optional. The names of the VLANs of the project: one `{ "id": 10, "name": "Offices" }` for each VLAN that has a name, lowest `id` first. `id` is a VLAN number (an integer from 1 to 4094), `name` a text of 32 characters at most. A VLAN stays a number on devices, ports and connections: the name is only shown next to it. |

## Canvas

| Field | Type | Meaning |
|-------|------|---------|
| `id` | string | Unique within the project. The application creates ids of the form `canvas-N`. |
| `name` | string | Name shown in the explorer. |
| `devices` | array | Devices on the canvas. |
| `connections` | array | Links between devices of the same canvas. |
| `areas` | array | Optional. The areas drawn behind the devices, in the order they are drawn, see below. Left out when the canvas has none. |
| `marks` | array | Optional. The annotations written on the canvas in annotation mode, in the order they were written, see below. Left out when there are none. |
| `viewport` | object | Pan and zoom of the view: `x`, `y` (numbers) and `zoom` (number greater than 0). |
| `deviceCounter` | integer | Number the next device id (`dev-N`) will use. |
| `connectionCounter` | integer | Number the next connection id (`conn-N`) will use. |

Device and connection ids are unique within their canvas, not across the
project: two canvases may both contain a `dev-0`. A counter is always greater
than the number in every `dev-N` / `conn-N` id in use on its canvas, so a new
item never takes the id of an existing one.

### Device

| Field | Type | Meaning |
|-------|------|---------|
| `id` | string | Unique within the canvas. |
| `type` | string | Device type, e.g. `PC`, `Switch`, `Router`, `Server`, `Firewall`, `AccessPoint`, `LoadBalancer`, `Database`, `Cloud`. |
| `templateId` | string | Optional. Template the device was created from (icon and display name). |
| `label` | string | Name of the device. |
| `ip`, `subnet`, `gateway` | string | Device-level address. For a device with NICs these mirror its first NIC, and are empty when that NIC takes its address from DHCP. |
| `vendor`, `location` | string | Optional. |
| `notes` | string | Optional. Free text about the device; lines are separated by `\n`. |
| `position` | object | `x`, `y` on the canvas. |
| `vlan` | integer[] | Optional. VLAN ids the device carries. |
| `mac` | string | Optional. The MAC address of a switch, its identity in spanning tree: between switches of equal priority the lowest address becomes the root. Written `AA:BB:CC:DD:EE:FF`. A file without it (written before 0.9.5) is given one per switch when it is opened: `02:00:00:00:00:01`, `...:02` and so on in the order of `devices`, leaving out every address already used by a switch or a card of the same canvas, so the same file always gets the same addresses and nothing is reported. An address that is not a MAC is dropped (and the switch gets one). The MAC of a card is `nics[].mac`. |
| `stp` | object | Optional. Spanning tree of a switch. `enabled` (boolean), `mode` (`STP`, `RSTP`, `PVST+`, `MST`), `priority` (integer, 0 to 61440 in steps of 4096). **Absent means on, with priority 32768**: only `enabled: false` turns it off, and an off switch keeps its `mode` and `priority`. `mode` changes nothing in the answers: there is one tree for all the VLANs. |
| `portCount` | integer | Optional. Number of ports (switches, routers, firewalls). |
| `ports` | array | Optional. Per-port configuration, see below. |
| `nics` | array | Optional. Network interface cards (end devices), see below. |
| `routes` | array | Optional. Static routes of a router or firewall, see below. The device's `gateway` is its default route. |
| `firewallRules` | array | Optional. Rules of a firewall, in the order they are read: the first that matches decides. See below. |
| `portForwards` | array | Optional. Port forwards of a router or firewall, in the order they are read: the first that matches is taken. See below. |
| `dnsRecords` | array | Optional. The names a server answers for as a DNS server, see below. |

Port:

| Field | Type | Meaning |
|-------|------|---------|
| `id` | integer | Port number, unique within the device. |
| `name` | string | Optional. |
| `enabled` | boolean | Administrative state. |
| `speed` | `10M`, `100M`, `1G`, `2.5G`, `10G`, `auto` | Optional. |
| `vlan` | integer \| integer[] | Optional (switches). One VLAN for an access port, a list for a trunk. A trunk without a list carries every VLAN. Once any port of a switch has a VLAN, its ports without one are access ports in VLAN 1. |
| `portType` | `access`, `trunk`, `wan`, `lan`, `dmz` | Optional. `access` / `trunk` say how a switch port treats VLANs; the others are descriptive. |
| `poe` | boolean | Optional. |
| `description` | string | Optional. |
| `ip`, `subnet` | string | Optional. Layer 3 address of the port (routers, firewalls). |
| `nat` | boolean | Optional (routers, firewalls). Source NAT: a new flow the device forwards out of this port leaves with the address of the port, and its reply is sent on to the real sender. |
| `dhcpServer` | object | Optional (routers, firewalls). DHCP server for the network of this port: the pool it hands out, see below. |
| `securityZone` | `trust`, `untrust`, `dmz` | Optional (firewalls). The zone the firewall policy and rules refer to. |
| `ips` | boolean | Optional (firewalls). Kept as documentation. |
| `subinterfaces` | array | Optional (routers, firewalls). A router on a stick: one logical interface for each VLAN that reaches this port tagged, see below. Written in version 2. On any other device the list is kept and ignored, and does not make the file version 2. |
| `nativeVlan` | integer | Optional (trunks of switches and of other devices that bridge). The VLAN whose frames cross the cable untagged, from 1 to 4094. A trunk without it has VLAN 1 as native. Written in version 2 when it is not 1 on the trunk of a device that bridges (see [Versioning](#versioning)); on any other port it is kept, and does not make the file version 2. |

Sub-interface (an item of `subinterfaces`; its `vlan` is also its number: VLAN
10 on port 1 is "port 1.10"):

| Field | Type | Meaning |
|-------|------|---------|
| `vlan` | integer | From 1 to 4094, unique on the port. Frames tagged with it that reach the port belong to this interface, and what it sends leaves the port tagged with it. |
| `enabled` | boolean | Optional. `false` switches the sub-interface off; it is on when the field is missing. A disabled port disables its sub-interfaces too. |
| `ip`, `subnet` | string | Optional. Layer 3 address of the sub-interface: the gateway the hosts of that VLAN point at. |
| `nat` | boolean | Optional. Source NAT out of this sub-interface, as on a port. |
| `dhcpServer` | object | Optional. DHCP server for the network of this sub-interface, as on a port. |
| `securityZone` | `trust`, `untrust`, `dmz` | Optional (firewalls). |
| `description` | string | Optional. |

The untagged traffic of a port that has sub-interfaces belongs to the `ip`
and `subnet` of the port itself.

NIC:

| Field | Type | Meaning |
|-------|------|---------|
| `id` | string | Unique within the device, e.g. `nic-1`. |
| `name` | string | Interface name, e.g. `eth0`. |
| `enabled` | boolean | Administrative state. |
| `speed` | `10M`, `100M`, `1G`, `2.5G`, `10G`, `auto` | Link speed. |
| `ip`, `subnet`, `gateway` | string | Address of the interface. Empty while `dhcp` is `true`. |
| `dns` | string | Optional. Address of the DNS server the card asks when a name is used in place of an address. Not on a card whose `dhcp` is `true`: there it comes with the lease. |
| `dhcp` | boolean | Optional. `true`: the card takes its address, mask, gateway and DNS server from the DHCP server of its network, and keeps none of its own. |
| `dhcpServer` | object | Optional (servers). DHCP server for the network of this card: the pool it hands out, see below. Not on a card whose `dhcp` is `true`. |
| `mac`, `description` | string | Optional. |

DHCP pool (`dhcpServer` of a port or of a NIC):

| Field | Type | Meaning |
|-------|------|---------|
| `start` | string | First address of the range handed out. |
| `end` | string | Last address of the range. Both must be in the network of the interface. |
| `gateway` | string | Optional. Gateway handed out with the address. Without it: the address of the port itself on a router or firewall, none on a server. |
| `dns` | string | Optional. Address of the DNS server handed out with the address. It may be on any network. Without it the cards served get none. |

The mask handed out is the one of the interface. **A lease is never written
in the file**: which card gets which address is worked out from the drawing
each time, in the order of the `devices` array and, within a device, of its
`nics`. Each card gets the lowest address of the range that is not written on
any port or NIC of the canvas and is not leased already.

Route:

| Field | Type | Meaning |
|-------|------|---------|
| `id` | string | Unique within the device, e.g. `route-1`. |
| `destination` | string | Network in CIDR form, e.g. `192.168.30.0/24`. `0.0.0.0/0` is a default route. |
| `nextHop` | string | Address the traffic is handed to. It must be on a network one of the device's ports is in, or the route cannot be used. |
| `description` | string | Optional. |

Firewall rule:

| Field | Type | Meaning |
|-------|------|---------|
| `id` | string | Unique within the device, e.g. `rule-1`. |
| `action` | `allow`, `deny` | What the rule does with the traffic it matches. |
| `service` | `any`, `ping`, `web`, `email`, `dns` | The traffic it applies to. `dns` is a name lookup. |
| `source`, `destination` | string | `any`, a zone (`trust`, `untrust`, `dmz`), an address or a network in CIDR form. |
| `enabled` | boolean | Optional. `false` switches the rule off; a rule is on when the field is missing. |
| `description` | string | Optional. |

Rules are read in the order of the array. When none matches, the zones of
the two ports decide: traffic towards a more trusted zone is denied
(`untrust` → `trust`, `untrust` → `dmz`, `dmz` → `trust`), the rest is
allowed.

Port forward:

| Field | Type | Meaning |
|-------|------|---------|
| `id` | string | Unique within the device, e.g. `forward-1`. |
| `service` | `any`, `ping`, `web`, `email`, `dns` | The traffic it takes. |
| `port` | integer | The port whose address is published: what arrives for that address, for the service, is forwarded. |
| `vlan` | integer | Optional, from 1 to 4094. With it, the address published is the one of the sub-interface of that VLAN on the port. Written in version 2. |
| `to` | string | The address the traffic is sent on to. |
| `enabled` | boolean | Optional. `false` switches the forward off; a forward is on when the field is missing. |
| `description` | string | Optional. |

Forwards are read in the order of the array. The answer leaves with the
address of the port, the one that was asked. A firewall filters a forwarded
flow by its real destination, the `to` of the forward: the forward says
where the traffic goes, a rule has to say that it may.

DNS record:

| Field | Type | Meaning |
|-------|------|---------|
| `id` | string | Unique within the device, e.g. `record-1`. |
| `name` | string | Host name, with at least one dot: `gestionale.azienda.example`. Upper and lower case are the same. |
| `address` | string | The address the name stands for. |

Records are read on devices of type `Server`. A server answers only for the
names in its list; a name written twice gives the address of its first
record. A record whose `name` is not a host name, or whose `address` is not
an address, is kept in the file and not used. **The address a name resolved
to is never written in the file**: a name is looked up again each time a
question uses it, by a request to the `dns` address of the card that asks.

### Connection

| Field | Type | Meaning |
|-------|------|---------|
| `id` | string | Unique within the canvas. |
| `source`, `target` | string | Ids of the two devices, both on the same canvas. |
| `sourceHandle`, `targetHandle` | string \| null | Optional. Side of the device the line is drawn from. |
| `sourcePort`, `sourceNic` | integer, string | Optional. Port (`ports[].id`) or NIC (`nics[].id`) of the source device the link is attached to. |
| `targetPort`, `targetNic` | integer, string | Optional. The same for the target device. |
| `type` | string | Optional. Connection type, e.g. `access`, `trunk`, `uplink`, `backbone`, or the `type` of a custom connection template. |
| `bandwidth` | string | Optional. |
| `vlan` | integer[] | Optional. |
| `label`, `color` | string | Optional. |
| `medium` | `copper`, `fibre`, `wifi`, `dsl`, `ftth`, `mobile`, `satellite` | Optional. What the cable is, for the time a packet takes on it. Without it the medium is worked out: `wifi` between a laptop, a smartphone or a tablet and an access point, `copper` otherwise. |
| `lengthM` | number | Optional. Length of the cable in metres, more than 0 and at most 40,000,000 (40,000 km): 5 µs of propagation for every km. Without it the cable has no length. |
| `delayMs` | number | Optional. A one-way delay written by hand, in ms, from 0 to 10,000. It takes the place of `medium` and `lengthM` for the time of the link, which keeps them. |
| `stpPortState` | `forwarding`, `blocking`, `disabled`, `learning` | Optional. Kept in the file and written back, but read by nothing: which ports are blocked is worked out from the drawing, not stored. |
| `stpPortPriority` | integer | Optional. Kept in the file and written back, but read by nothing. |

An end of a connection is attached to at most one interface: a port or a NIC,
never both. An interface is used by at most one connection. A file written
before `medium`, `lengthM` and `delayMs` existed has links with none of them:
their medium is worked out and they have no length, and the time of a ping
on them is worked out the same way as on a link drawn today.

### Area

An area is a rectangle with a short label, drawn behind a group of devices to
say what they are (`Core`, `Edge`, `Uffici`). It is a drawing and nothing
else: no device belongs to it, and nothing that follows a packet reads it.

| Field | Type | Meaning |
|-------|------|---------|
| `id` | string | Unique within the canvas. The application creates ids of the form `area-N`. |
| `label` | string | The text in its corner: one line of 40 characters at most. May be empty. |
| `color` | `slate`, `green`, `amber`, `red`, `violet`, `teal` | One of the six colours of the palette. Each has a value in the light theme and one in the dark. |
| `position` | object | `x`, `y` of its top left corner on the canvas. |
| `size` | object | `width`, `height` (numbers greater than 0; the application makes none smaller than 120 by 80). |

Fields this document does not list are not kept on an area.

### Mark

A mark is an annotation written by hand on the canvas in annotation mode
(«Modalità appunti»): a line, words, an arrow, a ring, a tick, a cross. It is
drawn over the devices and the cables, only while the mode is on, and like an
area it is a drawing and nothing else. What is written during a presentation is
the same sheet, and is written to the file like the rest.

| Field | Type | Meaning |
|-------|------|---------|
| `id` | string | Unique within the canvas. The application creates ids of the form `mark-N`. |
| `kind` | `pen`, `text`, `arrow`, `ellipse`, `tick`, `cross` | What it is. |
| `color` | `accent`, `red`, `green`, `ink` | `accent` is the orange of the logo, `ink` the colour of the text of the theme; each has a value in the light theme and one in the dark. |
| `width` | `thin`, `thick` | How thick its lines are; for `text`, how large the words are. |
| `points` | array of numbers | Points of the canvas, `x` and `y` one after the other (written on one line). `pen`: every point the line goes through, one at least. `arrow`: the tail, then the tip. `ellipse`, `tick`, `cross`: two opposite corners of the box it is drawn in. `text`: the top left of the first line. |
| `text` | string | Only for `text`: the words, one line or more (`\n` between lines), 300 characters at most. |
| `seed` | integer | From 1 to 2147483647: what the slight hand-drawn wobble of the mark is worked out from, so that it is drawn the same every time. |

Fields this document does not list are not kept on a mark.

## Templates

`templates.devices` and `templates.connections` hold the custom templates
defined in the application that saved the file (built-in templates are not
written). They let a project that uses a custom device or connection type be
opened on another installation.

Device template, in this order: `id`, `name`, `type`, `icon` (the drawing the
device is shown with: `pc`, `laptop`, `server-web`… the name of one of the
files of `frontend/src/assets/device-drawings`), `color` (kept, not shown),
`terraformFields` (object, optional), `isCustom`,
`supportsVLAN`, `supportsSTP`, `supportsPorts`, `supportsNICs` (booleans),
`portOptions` (integer[], optional), `defaultPortCount` (integer, optional).

Connection template, in this order: `id`, `name`, `type`, `description`
(optional), `color`, `lineStyle` (`solid`, `dashed`, `dotted`), `strokeWidth`
(number), `strokeWidthHighlighted` (number, optional), `strokeDasharray`
(string, optional), `isCustom`.

`isCustom` is written as `true` and read as `true` whatever the file says: a
template that arrives in a project file is a custom template.

A file written before the drawings has the name of an Iconify icon in `icon`
(`mdi:server`). It is read as it is, and the template is shown with the
drawing of its base type until it is given one.

When a file is opened, a template is added only if none with the same `id`
exists (for connection templates: nor one with the same `type`). Existing
templates are never overwritten.

## Reading a file

A file is refused, with nothing changed, when:

- it is not valid JSON;
- `format` is missing or is not `"pixelcake-project"`;
- `version` is not a positive integer, or is greater than the version the
  application knows (the file was written by a newer version);
- `canvases` is missing or empty;
- a canvas is not an object, or has no `devices` array or no `connections`
  array.

Everything else is repaired, and each repair is reported to the user:

| Found in the file | Repair |
|-------------------|--------|
| No `version` | Read as version 1. |
| No `name` | `"Progetto senza nome"`. |
| No `description` | Empty. |
| No `settings`, or fields of it missing or of the wrong type | The defaults shown in the example. An unknown `emailMode` is dropped. |
| A `dns` of the settings that is not an IPv4 address | Dropped: the project has no default DNS server. (An empty one is dropped without a word.) |
| A `vlans` of the settings that is not an array; an entry of it without an `id` from 1 to 4094 or without a `name`, or repeating the `id` of an earlier entry; a `name` longer than 32 characters | The list is dropped; the entry is dropped (the first of two with one `id` is kept); the name is cut to 32 characters. |
| Canvas without `name` | `Canvas N`, N being its position. |
| Canvas without `id`, or with an `id` already used by an earlier canvas | A new `canvas-N` id. |
| `activeCanvasId` not among the canvases | The first canvas. |
| `viewport` missing or not usable | `{ "x": 0, "y": 0, "zoom": 1 }`. |
| A device that is not an object, has no `id` or `type`, or repeats an `id` | Dropped. |
| A device without `label`, `ip`, `subnet`, `gateway` or `position`, or with invalid entries in `ports` / `nics` | Completed: `label` becomes the id, addresses become empty, `position` becomes `0, 0`, invalid interface entries are dropped. |
| A `notes` that is not text | Dropped: the device keeps everything else. |
| A route without `id`, `destination` or `nextHop`; a rule without `id`, with an `action` other than `allow` / `deny`, an unknown `service`, or no `source` / `destination`; a port forward without `id`, with an unknown `service`, a `port` that is not an integer, or no `to` | Dropped: the other routes, rules and forwards keep their order. |
| A sub-interface that is not an object, or whose `vlan` is not an integer from 1 to 4094, or repeats the `vlan` of an earlier one on the same port; a `dhcpServer` of a sub-interface that is not readable (as for a port); a `subinterfaces` that is not an array; a `nativeVlan` that is not an integer from 1 to 4094; a port forward whose `vlan` is present and is not an integer from 1 to 4094 | Dropped (the first sub-interface of a VLAN is kept; a port forward with a bad `vlan` is dropped whole, because without the VLAN it would publish the port itself): the port keeps everything else. |
| A `dhcpServer` that is not an object, or without `start` or `end` as text, or with a `gateway` or a `dns` that is not text; a `dhcp` that is not a boolean; a `dns` of a NIC that is not text | Dropped: the port or NIC keeps everything else. |
| A DNS record without `id`, `name` or `address` as text | Dropped: the other records keep their order. |
| An area that is not an object, or without a `position` or a `size` made of numbers (a `size` of 0 or less included); an `areas` that is not an array | Dropped: there is nothing to draw. |
| An area without `id`, or with one an earlier area has; with a `color` that is not of the palette; with a `label` that is not text; smaller than 120 by 80 | Completed: a new `area-N` id, the colour `slate`, an empty label, the smallest size. |
| A mark that is not an object, with an unknown `kind`, with `points` that are not all numbers or fewer than its kind needs (2 numbers for `pen` and `text`, 4 for the others), or a `text` mark without words; a `marks` that is not an array | Dropped: there is nothing to draw. |
| A mark without `id`, or with one an earlier mark has; with an unknown `color` or `width`; without a usable `seed`; with an odd number of `points` | Completed: a new `mark-N` id, the colour `accent`, the width `thin`, a seed worked out from the mark (the same every time), the last lone number dropped. |
| A connection that is not an object or has no `id`, `source` or `target` | Dropped. |
| Connections sharing an `id` | The first one is kept. |
| A connection whose `source` or `target` is not a device of the canvas | Dropped. |
| A `medium` the application does not know, a `lengthM` that is not a number above 0 and up to 40,000,000, a `delayMs` that is not a number from 0 to 10,000 | Dropped: the connection keeps everything else. |
| A counter missing, not a non-negative integer, or not above the ids in use | Raised to one above the highest id in use. |
| No `templates` | None. |
| A template missing a required field | Dropped. |

Seven normalisations are applied silently, so that files written by earlier
versions (or by hand) keep working:

- a connection end attached to a port or NIC its device does not have, or to
  an interface already used by an earlier connection, is detached; then every
  unattached end is attached to the first free interface of its device (the
  lowest-numbered free enabled port, otherwise the first free enabled NIC,
  otherwise the first free interface). An end stays unattached when its
  device has no free interface, or is a firewall whose ports carry security
  zones: choosing the port there is choosing a policy;
- the device-level `ip`, `subnet` and `gateway` of a device with NICs are set
  from its first NIC;
- a NIC whose `dhcp` is `true` loses whatever `ip`, `subnet`, `gateway` and
  `dns` it carries: they are not used while it is on DHCP, and could be
  mistaken for what it is leased;
- the `notes` of a device lose the white space around them and get one kind
  of line end (`\n`); notes left empty are dropped;
- the `vlans` of the settings are put in the order of their `id`, their names
  lose the white space around them, and an empty list is dropped;
- the `label` of an area is made one line, without the white space around
  it, and an empty `areas` list is dropped;
- the `points` of a mark are rounded to a tenth, the `text` of a mark loses
  the white space at the end of its lines and around it, a mark that is not
  `text` loses any `text`, and an empty `marks` list is dropped.

A file that is already in this form is read back exactly as it was written.

## Writing a file

- Keys are written in a fixed order: for each object, the fields in the order
  this document lists them, then any other field in alphabetical order.
  Saving the same project twice gives the same text, apart from `savedAt`.
- Fields without a value are omitted, not written as `null` (`sourceHandle`
  and `targetHandle` are the exception: `null` is a value for them).
- Fields this document does not list are kept on devices, ports, NICs,
  connections and templates. At the top level, on a canvas, in the settings,
  on an area and on a mark they are not preserved.
- The `points` of a mark are written on one line, whatever their number.

## Versioning

`version` is increased when a reader of the previous version could no longer
read the file correctly. A reader must refuse a file whose `version` is
greater than the one it implements. New optional fields do not change the
version, unless a reader that ignores them would get the drawing wrong.

Version 2 adds sub-interfaces, the native VLAN of a trunk and the `vlan` of a
port forward. A file is written as version 2 when a port of a device that
routes has a non-empty `subinterfaces` list, when a trunk port of a device
that bridges has a `nativeVlan` other than 1, or when a port forward has a
`vlan`; otherwise it is written as version 1. A device routes when its `type`
contains `router` or `firewall`. It bridges when it does not route and is a
switch, an access point, a hub or a bridge (by its `type`, or its
`templateId` for the last three), or has ports and is neither an Internet or
Cloud symbol nor a load balancer. Case does not matter. An empty list or a
native VLAN of 1 does not count, nor does a list or a native VLAN on any
other device or port, which a YAML import may leave there: they are kept as
they are. The version says what the file needs, not what the application that
saved it could write: a version 1 reader opens every drawing that does not use
the new fields, and a drawing that does use them is refused as "newer" instead
of being read with its VLANs lost. Reading a file gives the version its
drawing needs, so a project that stops using them is saved as version 1 again.
