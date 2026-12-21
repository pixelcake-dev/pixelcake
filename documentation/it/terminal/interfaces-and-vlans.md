---
title: Interfacce e VLAN
description: I comandi che accendono e spengono un'interfaccia, le danno un indirizzo e un gateway, mettono la porta di uno switch in una VLAN e impostano lo spanning tree di uno switch.
order: 3
---

Un'interfaccia è una porta di uno switch, di un router o di un firewall, numerata da 1, oppure una scheda di rete di ogni altro dispositivo, chiamata per nome (`eth0`). I comandi di questa pagina cambiano un'interfaccia alla volta, come fa la finestra del dispositivo, e la modifica resta nel disegno come ogni altra. Due altri gruppi di impostazioni appartengono a un'interfaccia e hanno pagine proprie: la zona di sicurezza e il NAT in [Firewall e NAT](firewall-and-nat.md), il server DHCP, il client DHCP e il server DNS in [DHCP e DNS](dhcp-and-dns.md).

Nella sintassi qui sotto `<id>` è il numero di una porta o il nome di una scheda, `<n>` il numero di una porta, `<name>` il nome di una scheda. Un dispositivo si indica con il nome che ha sul canvas, oppure con uno dei suoi indirizzi; `[on] <device>` si può tralasciare dentro `use <device>` (vedi [Dentro un dispositivo](#inside-a-device)). La [panoramica](index.md#conventions) spiega il resto della notazione. I comandi sono in inglese, come tutto il terminale.

## interface … up | down {#up-down}

```text
interface <id> up|down [on] <device>
enable port <n> [on] <device>
disable port <n> [on] <device>
```

Accende o spegne un'interfaccia, come fa «Porta attiva» nella finestra di uno switch, di un router o di un firewall. Un'interfaccia spenta non porta nulla: un pacchetto che ha un'altra strada la prende, gli altri si fermano lì, e il motivo nomina l'interfaccia.

| Parametro | Che cos'è |
|---|---|
| `<id>` | Il numero di una porta (`3`) o il nome di una scheda di rete (`eth0`) |
| `<device>` | Il dispositivo a cui appartiene l'interfaccia |

`enable port <n>` e `disable port <n>` equivalgono a `interface <n> up` e `interface <n> down`, solo per le porte.

```ncl sample=office
pixelcake> interface 2 down on SW-Office
port 2 on SW-Office is now down
pixelcake> ping PC-2 from PC-1
Pinging PC-2 (192.168.10.12) from PC-1...
Ping failed (blocked): request: port 2 on SW-Office is disabled
  dropped at: SW-Office
pixelcake> interface 2 up on SW-Office
port 2 on SW-Office is now up
pixelcake> disable port 2 on SW-Office
port 2 on SW-Office is now down
pixelcake> enable port 2 on SW-Office
port 2 on SW-Office is now up
pixelcake> interface eth0 down on PC-2
interface eth0 on PC-2 is now down
```

## interface … ip {#ip}

```text
interface <id> ip <address>[/<prefix>] [on] <device>
interface <id> ip none [on] <device>
interface <id> address <address>[/<prefix>] [on] <device>
```

L'indirizzo di una porta di un router o di un firewall, oppure di una scheda di rete. Su un router o su un firewall l'indirizzo di una porta è il gateway dei dispositivi collegati lì, e la sua rete si raggiunge senza bisogno di rotte. `ip none` toglie l'indirizzo.

| Parametro | Che cos'è |
|---|---|
| `<address>` | Un indirizzo IPv4, `10.0.0.1` |
| `/<prefix>` | La lunghezza della maschera, da 0 a 32: `/30` è 255.255.255.252. Senza, resta la maschera che l'interfaccia ha già, e un indirizzo nuovo prende `/24` |

Al posto di `ip` si può scrivere `address`. Un indirizzo scritto su una scheda che prende l'indirizzo dal DHCP toglie la scheda dal DHCP. Le porte di uno switch non hanno indirizzo: lo switch ne ha uno suo, che si imposta con `set ip` ([Dispositivi e indirizzi](devices-and-addresses.md#set)).

```ncl sample=office
pixelcake> interface 3 ip 10.0.0.1/30 on Router-1
port 3 on Router-1: 10.0.0.1 / 255.255.255.252
pixelcake> show ip Router-1
Router-1 — addressing
  ip:       192.168.10.1
  subnet:   255.255.255.0
  gateway:  -
  port 1: 192.168.10.1 / 255.255.255.0
  port 2: 192.168.20.1 / 255.255.255.0
  port 3: 10.0.0.1 / 255.255.255.252
pixelcake> interface 3 address 10.0.0.5 on Router-1
port 3 on Router-1: 10.0.0.5 / 255.255.255.252
pixelcake> interface 3 ip none on Router-1
port 3 on Router-1 has no address now
pixelcake> interface eth0 ip 192.168.10.21 on PC-1
interface eth0 on PC-1: 192.168.10.21 / 255.255.255.0
```

## interface … gateway {#gateway}

```text
interface <name> gateway <address> [on] <device>
interface <name> gateway none [on] <device>
```

Il gateway predefinito di una scheda di rete: dove la scheda manda ciò che non sta sulla sua rete. Solo le schede hanno un gateway; la rotta predefinita di un router o di un firewall si imposta con `set gateway` o con `add route default` ([Rotte](routes.md)). Il motore controlla che il gateway sia l'indirizzo di un router sulla rete della scheda, e lo dice quando non lo è.

| Parametro | Che cos'è |
|---|---|
| `<name>` | Il nome di una scheda di rete, `eth0` |
| `<address>` | L'indirizzo del gateway, sulla rete della scheda |

```ncl sample=office
pixelcake> interface eth0 gateway 192.168.10.254 on PC-1
interface eth0 on PC-1: gateway 192.168.10.254
pixelcake> ping Web-01 from PC-1
Pinging Web-01 (192.168.20.10) from PC-1...
Ping failed (blocked): request: PC-1 uses gateway 192.168.10.254, but Router-1 port 1 on its network is 192.168.10.1
  dropped at: PC-1
pixelcake> interface eth0 gateway 192.168.10.1 on PC-1
interface eth0 on PC-1: gateway 192.168.10.1
pixelcake> interface eth0 gateway none on PC-2
interface eth0 on PC-2 has no gateway now
pixelcake> ping Web-01 from PC-2
Pinging Web-01 (192.168.20.10) from PC-2...
Ping failed (blocked): request: no default gateway configured on PC-2
  dropped at: PC-2
pixelcake> interface 1 gateway 10.0.0.1 on Router-1
port 1 on Router-1 is a port: ports have no gateway
  the default route of Router-1 is: set gateway of Router-1 to <address>
```

## interface … access {#access}

```text
interface <n> access <vlan> [on] <switch>
```

La porta diventa una porta di accesso in una VLAN. La prima porta di uno switch che riceve una VLAN fa sì che lo switch applichi le VLAN porta per porta, e la risposta lo dice: da quel momento ogni porta che nessuno ha impostato è nella VLAN 1 ([perché](../building/vlans.md#vlan-1)).

| Parametro | Che cos'è |
|---|---|
| `<n>` | Il numero di una porta di uno switch |
| `<vlan>` | Una VLAN, da 1 a 4094 |

```ncl sample=office
pixelcake> interface 1 access 10 on SW-Office
port 1 on SW-Office is now an access port in VLAN 10
  SW-Office now applies VLANs port by port: the ports you did not set are in VLAN 1
pixelcake> interface 2 access 10 on SW-Office
port 2 on SW-Office is now an access port in VLAN 10
pixelcake> trace PC-2 from PC-1
Tracing route to PC-2 (192.168.10.12) from PC-1:
  1  ○ PC-1 (PC)
  2  ○ SW-Office (Switch)  — VLAN 10
  3  ● PC-2 (PC)
Trace complete: destination reached.
pixelcake> interface 2 access 20 on SW-Office
port 2 on SW-Office is now an access port in VLAN 20
pixelcake> ping PC-2 from PC-1
Pinging PC-2 (192.168.10.12) from PC-1...
Ping failed (blocked): request: VLAN 10 does not leave through port 2 on SW-Office: it is an access port in VLAN 20
  dropped at: SW-Office
```

## interface … trunk {#trunk}

```text
interface <n> trunk <vlan>,<vlan>,… [on] <switch>
interface <n> trunk all [on] <switch>
```

La porta diventa un trunk e trasporta le VLAN dell'elenco, ciascuna con la sua etichetta. L'elenco si può scrivere `10,20` oppure `10, 20`; `all`, o nessun elenco, fa un trunk per tutte le VLAN. Un trunk per tutte le VLAN è l'unica impostazione di VLAN che non fa applicare le VLAN allo switch: da sola non cambia nulla.

| Parametro | Che cos'è |
|---|---|
| `<n>` | Il numero di una porta di uno switch |
| `<vlan>,<vlan>,…` | Le VLAN che il trunk trasporta, ciascuna da 1 a 4094 |

```ncl sample=company
pixelcake> show interfaces SW-Uffici
IFACE      KIND   STATE   IP               VLAN       MODE-ZONE  LINK
1          port   up      -                10         access     PC-Contabilità (eth0)
2          port   up      -                10         access     PC-Vendite (eth0)
3          port   up      -                10         access     Stampante (eth0)
4          port   up      -                20         access     AP-Uffici (eth0)
5          port   up      -                1          access     -
6          port   up      -                1          access     -
7          port   up      -                1          access     -
8          port   up      -                10,20      trunk      SW-Core (port 1)
pixelcake> interface 8 trunk 10 on SW-Uffici
port 8 on SW-Uffici is now a trunk carrying VLANs [10]
pixelcake> ping Web-Gestionale from AP-Uffici
Pinging Web-Gestionale (192.168.30.30) from AP-Uffici...
Ping failed (blocked): request: VLAN 20 does not leave through port 8 on SW-Uffici: it is a trunk carrying VLANs [10]
  dropped at: SW-Uffici
pixelcake> interface 8 trunk 10,20 on SW-Uffici
port 8 on SW-Uffici is now a trunk carrying VLANs [10,20]
```

```ncl sample=office
pixelcake> interface 8 trunk 10,20 on SW-Office
port 8 on SW-Office is now a trunk carrying VLANs [10,20]
  SW-Office now applies VLANs port by port: the ports you did not set are in VLAN 1
pixelcake> interface 8 trunk all on SW-Office
port 8 on SW-Office is now a trunk carrying every VLAN
  no port of SW-Office has a VLAN any more: it forwards everything as it comes
```

## interface … default {#default}

```text
interface <n> default [on] <switch>
```

La porta non ha più una VLAN sua, come quando lo switch è stato disegnato. Se era l'ultima porta con una VLAN, lo switch smette di applicare le VLAN e inoltra tutto così come arriva, e la risposta lo dice.

| Parametro | Che cos'è |
|---|---|
| `<n>` | Il numero di una porta di uno switch |

```ncl sample=office
pixelcake> interface 1 access 10 on SW-Office
port 1 on SW-Office is now an access port in VLAN 10
  SW-Office now applies VLANs port by port: the ports you did not set are in VLAN 1
pixelcake> interface 1 default on SW-Office
port 1 on SW-Office has no VLAN of its own now
  no port of SW-Office has a VLAN any more: it forwards everything as it comes
```

## interface … native {#native}

```text
interface <n> native <vlan>|none [on] <switch>
```

La VLAN nativa di un trunk: la VLAN le cui trame attraversano il cavo senza etichetta. È la VLAN 1 se la porta non ne indica un'altra; `none` la riporta a 1. Una porta access non ne ha, e rifiuta. I due capi di un cavo dovrebbero essere d'accordo: con VLAN native diverse le trame senza etichetta cambiano VLAN. La risposta avvisa quando l'altro capo del cavo porta queste trame altrove: una porta di uno switch, o di un dispositivo che fa da switch, che applica le VLAN e mette le trame senza etichetta in un'altra VLAN, o una porta di un router o di un firewall con una sottointerfaccia per quella VLAN: la sottointerfaccia non le riceve più.

## Sottointerfacce {#subinterfaces}

```text
interface <n>.<vlan> up|down [on] <router>
interface <n>.<vlan> ip <address>[/<prefix>] [on] <router>
add interface <n>.<vlan> [on] <router>
remove interface <n>.<vlan> [from] <router>
```

Una sottointerfaccia è l'interfaccia di una VLAN su una porta di un router o di un firewall (router on a stick): `1.10` è la VLAN 10 sulla porta 1. La prima impostazione la crea (`ip`, `up`, `down`, `zone`, `nat` e `pool` funzionano come su una porta); `add interface` ne crea una senza indirizzo. Switch e host rifiutano. Una sottointerfaccia non può stare nella stessa rete di un'altra interfaccia del router: un indirizzo che la mette sulla rete di una porta, di una scheda o di un'altra sottointerfaccia viene rifiutato, e così anche l'indirizzo di una porta sulla rete di una sottointerfaccia. Una sovrapposizione fra due porte non viene controllata, qui come nella finestra.

## add vlan, remove vlan {#device-vlans}

```text
add vlan <id> [to] <device>
remove vlan <id> from <device>
```

L'elenco delle VLAN di un dispositivo, quello della scheda «Generale» della sua finestra. Su uno switch sono le VLAN che lo switch conosce: le trame di ogni altra VLAN vengono scartate, e l'elenco vuoto vuol dire tutte. Su ogni altro dispositivo sono le VLAN che la sua interfaccia accetta con l'etichetta su una porta trunk. La VLAN di ogni porta si imposta con `interface … access` e `interface … trunk`, qui sopra; questo elenco serve di rado ([di più](../building/vlans.md#device-vlans)).

| Parametro | Che cos'è |
|---|---|
| `<id>` | Una VLAN, da 1 a 4094 |
| `<device>` | Un dispositivo qualsiasi |

```ncl sample=office
pixelcake> add vlan 10 to SW-Office
SW-Office: added to VLAN 10 (now [10])
pixelcake> show vlans
VLAN   MEMBERS
10     SW-Office
pixelcake> remove vlan 10 from SW-Office
SW-Office: removed from VLAN 10 (no VLANs left — untagged)
pixelcake> remove vlan 20 from PC-1
PC-1 is not a member of VLAN 20
```

## spanning-tree {#spanning-tree}

```text
spanning-tree on|off [on] <switch>
spanning-tree priority <n> [on] <switch>
stp on|off|priority …
spanning tree on|off|priority …
```

Degli switch chiusi in un anello si passerebbero una trama all'infinito. Lo spanning tree lo impedisce: gli switch si accordano su uno di loro come radice, ognuno prende la strada che costa meno per arrivarci, e ogni porta che non serve viene bloccata. Questi comandi lo impostano su uno switch: se partecipa, e la sua priorità di bridge. La priorità più bassa di una parte collegata del disegno fa di quello switch la sua radice, e tra due priorità uguali vince l'indirizzo MAC più basso (lo stampa `show config`). Uno switch che nessuno ha impostato partecipa, con priorità 32768.

| Parametro | Che cos'è |
|---|---|
| `on`, `off` | Lo switch partecipa all'albero, o no. Da spento, uno switch non blocca nessuna delle sue porte e lascia passare i messaggi degli altri: un anello resta interrotto finché almeno uno dei suoi switch partecipa. La sua modalità e la sua priorità restano per quando lo si riaccende |
| `<n>` | La priorità di bridge: un multiplo di 4096 da 0 a 61440 (0, 4096, 8192 … 61440). Vince la più bassa |
| `<switch>` | Uno switch. Ogni altro dispositivo viene rifiutato |

La risposta dice che cosa è cambiato e che cosa ne segue: quali switch sono ora le radici, quante porte sono bloccate e, se spegnere lo spanning tree lascia un anello che niente interrompe, la tempesta di broadcast che ne nasce. `show spanning-tree` stampa tutto l'albero ([show spanning-tree](show.md#show-spanning-tree)). Dentro `use <switch>` lo switch si tralascia. La modalità dello switch (STP, RSTP, PVST+, MST) si imposta nella sua finestra e non cambia le risposte: l'albero è uno solo per tutte le VLAN.

Come `interface … down`, questi comandi sono una modifica del disegno: restano con il disegno, funzionano anche in modalità presentazione (sul disegno con i suoi guasti), e fuori da essa Ctrl + Z li annulla.

```ncl sample=two-sites
pixelcake> spanning-tree priority 0 on SW-Piano-2
SW-Piano-2: bridge priority is now 0
  now: SW-Piano-2 and SW-Filiale are the roots (was SW-Core and SW-Filiale); 1 port is blocked
pixelcake> spanning-tree priority 4096 on SW-Piano-1
SW-Piano-1: bridge priority is now 4096
  now: SW-Piano-2 and SW-Filiale are the roots; 1 port is blocked
```

Spegnerlo su tutti gli switch dell'anello lascia un anello che niente interrompe, e la risposta lo segnala. Riaccenderlo restituisce l'albero:

```ncl sample=two-sites
pixelcake> spanning-tree off on SW-Piano-1
SW-Piano-1: spanning tree is now off
  now: SW-Core and SW-Filiale are the roots; 1 port is blocked
pixelcake> spanning-tree off on SW-Piano-2
SW-Piano-2: spanning tree is now off
  now: SW-Core and SW-Filiale are the roots; 1 port is blocked
pixelcake> spanning-tree off on SW-Core
SW-Core: spanning tree is now off
  now: SW-Filiale is the root (was SW-Core and SW-Filiale); no port is blocked
  warning: loop without spanning tree: broadcast storm on SW-Core, SW-Piano-1, SW-Piano-2
pixelcake> spanning-tree on SW-Core
SW-Core: spanning tree is now on
  now: SW-Core and SW-Filiale are the roots (was SW-Filiale); 1 port is blocked
```

Dentro uno switch:

```ncl sample=two-sites
pixelcake> use SW-Piano-2
context: SW-Piano-2 — "from" is now implied, "exit" to leave
SW-Piano-2> spanning-tree off
SW-Piano-2: spanning tree is now off
  now: SW-Core and SW-Filiale are the roots; 1 port is blocked
SW-Piano-2> show stp
SW-Piano-2 — priority 32768, MAC 02:00:00:00:00:03
  spanning tree is off on SW-Piano-2: it takes no part in the tree, and none of its ports is blocked
SW-Piano-2> spanning-tree on
SW-Piano-2: spanning tree is now on
  now: SW-Core and SW-Filiale are the roots; 1 port is blocked
SW-Piano-2> exit
left SW-Piano-2
```

Una priorità che il protocollo non ha viene rifiutata, con i due valori più vicini. Anche ripetere ciò che è già impostato, un dispositivo che non è uno switch e una parola che non è un numero ricevono una risposta:

```ncl sample=two-sites
pixelcake> spanning-tree priority 5000 on SW-Piano-2
5000 is not a bridge priority: it is a multiple of 4096, from 0 to 61440
  the nearest are 4096 and 8192
pixelcake> spanning-tree priority 70000 on SW-Piano-2
70000 is not a bridge priority: it is a multiple of 4096, from 0 to 61440
  the nearest are 57344 and 61440
pixelcake> spanning-tree priority 4096 on SW-Core
SW-Core: the bridge priority is 4096 already
pixelcake> spanning-tree on SW-Core
SW-Core: spanning tree is on already
pixelcake> spanning-tree off on R-Sede
R-Sede is a Router, not a switch: spanning tree runs on switches only
pixelcake> spanning-tree priority high on SW-Core
unknown command: "spanning-tree priority high on SW-Core"
  a priority is a number, got "high" — try: spanning-tree priority <0-61440, a multiple of 4096> [on] <switch>
  type "help" for the command list
```

## Dentro un dispositivo {#inside-a-device}

```text
use <device>
exit
```

`use` fa di un dispositivo quello di cui parla ogni comando, fino a `exit`: il prompt prende il suo nome, e `on <device>` si tralascia.

```ncl sample=office
pixelcake> use SW-Office
context: SW-Office — "from" is now implied, "exit" to leave
SW-Office> interface 1 access 10
port 1 on SW-Office is now an access port in VLAN 10
  SW-Office now applies VLANs port by port: the ports you did not set are in VLAN 1
SW-Office> exit
left SW-Office
```

## Quando un comando è rifiutato {#refusals}

Un comando che non si può eseguire non cambia nulla, e dice perché, o come andava scritto:

```ncl sample=office
pixelcake> interface 1 access 5000 on SW-Office
unknown command: "interface 1 access 5000 on SW-Office"
  VLAN id must be a number from 1 to 4094, got "5000" — try: interface <n> access <vlan> [on] <device>
  type "help" for the command list
pixelcake> interface 9 down on SW-Office
SW-Office has no port 9 (ports 1-8)
pixelcake> interface 1 access 10 on PC-1
PC-1 has no interface "1" (it has: eth0)
pixelcake> interface 1 ip 10.1.1.1 on SW-Office
SW-Office is a Switch: its ports carry no address
  its own address is set with: set ip of SW-Office to <address>
```

## Vedi anche {#see-also}

- [VLAN](../building/vlans.md): che cos'è una VLAN, e come si imposta nella finestra di uno switch.
- [I comandi show](show.md#show-interfaces): `show interfaces`, `show vlans` e `show spanning-tree`, per leggere ciò che questi comandi hanno cambiato.
- [Firewall e NAT](firewall-and-nat.md) e [DHCP e DNS](dhcp-and-dns.md): le altre impostazioni di un'interfaccia.
