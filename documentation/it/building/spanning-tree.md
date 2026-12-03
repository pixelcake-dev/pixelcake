---
title: Spanning tree
description: Che cosa succede quando gli switch sono chiusi ad anello, quale porta si blocca e perché, che cosa cambia con un guasto, e che cosa fa un anello che niente apre.
order: 5.5
---

Due switch uniti da due cavi, o tre chiusi ad anello, hanno più di una strada per raggiungersi. È ciò che tiene in piedi la rete quando un cavo si rompe, ma una trama mandata a tutti girerebbe nell'anello all'infinito. Lo spanning tree apre l'anello: gli switch si accordano su uno di loro come radice, ognuno tiene la sua strada migliore per arrivarci, e le porte che avanzano vengono **bloccate**. Una porta bloccata non porta traffico finché non serve.

In PixelCake ogni switch partecipa, come fa uno switch appena tolto dalla scatola. Il motore ricava l'albero dal disegno com'è in quel momento, e ogni risposta lo segue.

## L'albero {#tree}

La rete di esempio «Due sedi: linea principale e di riserva» ha un anello: nella sede SW-Core, SW-Piano-1 e SW-Piano-2 sono uniti ciascuno agli altri due. Dei tre cavi uno deve restare fermo, ed è quello tra i due piani.

```ncl sample=two-sites
pixelcake> show spanning-tree on SW-Piano-2
SW-Piano-2 — priority 32768, MAC 02:00:00:00:00:03
  root SW-Core, cost 20000 through port 8
  PORT    TOWARDS              ROLE        STATE       COST
  port 1  PC-Sede-2 (eth0)     designated  forwarding  20000
  port 7  SW-Piano-1 (port 7)  alternate   blocked     20000
  port 8  SW-Core (port 7)     root        forwarding  20000
pixelcake> trace PC-Sede-2 from PC-Sede-1
Tracing route to PC-Sede-2 (192.168.1.12) from PC-Sede-1:
  1  ○ PC-Sede-1 (PC)
  2  ○ SW-Piano-1 (Switch)
  3  ○ SW-Core (Switch)
  4  ○ SW-Piano-2 (Switch)
  5  ● PC-Sede-2 (PC)
Trace complete: destination reached.
```

Decidono tre regole, in quest'ordine:

1. **La radice** è lo switch con la priorità di bridge più bassa. A parità di priorità è quello con l'indirizzo MAC più basso. Qui SW-Core ha priorità 4096 e gli altri 32768, il valore di uno switch che nessuno ha impostato.
2. **La strada verso la radice** di ogni altro switch è quella che costa meno. Il costo di una porta viene dalla velocità del suo collegamento, la più bassa tra quelle dei due capi: 2000000 per 10 Mbps, 200000 per 100 Mbps, 20000 per 1 Gbps, 8000 per 2,5 Gbps, 2000 per 10 Gbps. Una porta impostata su automatica segue quella all'altro capo, e due porte automatiche contano come 1 Gbps. Tra due strade che costano uguale vince quella che passa dallo switch con la priorità più bassa, poi con il MAC più basso; poi il numero di porta più basso.
3. **Su ogni cavo** un capo porta il traffico verso la radice: quello dello switch che le è più vicino. Un capo che non è né quello né la strada verso la radice del suo switch è bloccato.

Le parti del disegno che nessuna catena di switch unisce hanno un albero ciascuna, con una radice ciascuna: in questa rete la filiale è una parte a sé, e la sua radice è SW-Filiale. Una parte finisce dove c'è un router, un firewall, un simbolo di Internet o un dispositivo finale. Un access point, un hub o uno switch con lo spanning tree spento non partecipano e lasciano passare i messaggi degli altri.

## Sul canvas e nelle finestre {#on-the-board}

Una sbarretta di traverso su un cavo, vicino a un capo, segna la porta bloccata. C'è mentre disegni e mentre presenti, e nell'immagine che esporti; passaci sopra con il mouse per leggere lo switch e la porta. È grigia e non rossa: non c'è nulla di rotto.

![La sede delle due sedi. SW-Core è collegato a SW-Piano-1 e a SW-Piano-2, e i due piani sono collegati tra loro. Sul cavo tra i due piani, vicino a SW-Piano-2, una sbarretta attraversa il cavo: quella porta è bloccata.](../../media/spanning-tree/ring.it.svg "L'anello della sede: la sbarretta è la porta di SW-Piano-2 che lo spanning tree blocca.")

- **La finestra di uno switch**, scheda «Generale»: il gruppo «Spanning tree» ha «STP attivo», «Modalità STP», «Priorità del bridge» e, in sola lettura, l'«Indirizzo MAC» dello switch e il suo «Ruolo nel disegno»: «Radice», oppure la porta da cui va verso la radice.
- **La finestra di un cavo** tra switch dice che cosa fa ciascun capo: «Inoltra» o «Bloccata», e il ruolo della porta.

Uno switch riceve il suo indirizzo MAC quando viene aggiunto, e lo tiene: lo stesso disegno ha la stessa radice su ogni computer. Un disegno salvato prima della versione 0.9.5 riceve gli indirizzi dei suoi switch quando viene aperto, nell'ordine in cui sono stati disegnati.

## Scegliere la radice {#choosing-the-root}

Se nessuno sceglie, la radice è lo switch con il MAC più basso, cioè uno a caso. Chi progetta una rete la sceglie: lo switch al centro, da cui il traffico passa comunque. Si abbassa la sua priorità, nella sua finestra o dal terminale. Una priorità è un multiplo di 4096, da 0 a 61440.

```ncl sample=two-sites
pixelcake> spanning-tree priority 0 on SW-Piano-1
SW-Piano-1: bridge priority is now 0
  now: SW-Piano-1 and SW-Filiale are the roots (was SW-Core and SW-Filiale); 1 port is blocked
pixelcake> show spanning-tree on SW-Core
SW-Core — priority 4096, MAC 02:00:00:00:00:01
  root SW-Piano-1, cost 20000 through port 6
  PORT    TOWARDS              ROLE        STATE       COST
  port 1  Srv-File (eth0)      designated  forwarding  20000
  port 6  SW-Piano-1 (port 8)  root        forwarding  20000
  port 7  SW-Piano-2 (port 8)  designated  forwarding  20000
  port 8  R-Sede (port 1)      designated  forwarding  20000
```

Con lo switch di un piano come radice, il traffico dell'altro piano verso i server può dover attraversare il primo. I comandi sono nel [riferimento del terminale](../terminal/interfaces-and-vlans.md#spanning-tree).

## Quando si rompe qualcosa {#failures}

L'albero segue i guasti simulati in [modalità presentazione](../asking/presentation.md#failures). Spegni SW-Core e la porta tra i due piani si apre; il suo segno sparisce dal canvas, e i due PC della sede si raggiungono ancora. La risposta dice in una nota che la porta era bloccata:

```ncl sample=two-sites presentation
pixelcake> fail SW-Core
SW-Core is down
pixelcake> trace PC-Sede-2 from PC-Sede-1
Tracing route to PC-Sede-2 (192.168.1.12) from PC-Sede-1:
  1  ○ PC-Sede-1 (PC)
  2  ○ SW-Piano-1 (Switch)
  3  ○ SW-Piano-2 (Switch)
  4  ● PC-Sede-2 (PC)
  note: port 7 on SW-Piano-2 was blocked by spanning tree and is now open: on a real network this takes less than a second with RSTP, 30 to 50 seconds with classic STP
Trace complete: destination reached.
```

Taglia invece il cavo fermo, e non se ne accorge nessuno: non portava nulla.

```ncl continue
pixelcake> repair SW-Core
SW-Core is working again
pixelcake> fail link SW-Piano-1 to SW-Piano-2
link SW-Piano-1–SW-Piano-2 is down
pixelcake> ping PC-Sede-2 from PC-Sede-1
Pinging PC-Sede-2 (192.168.1.12) from PC-Sede-1...
Reply from 192.168.1.12: hops=5 time=0.26ms
```

## Una VLAN tagliata fuori {#vlan}

L'albero è uno solo per tutte le VLAN, e non guarda quali VLAN porta un trunk. Quando l'unico trunk che porta una VLAN è sul cavo bloccato, quella VLAN si ferma lì, e la risposta lo dice. Qui i due PC dei piani sono nella VLAN 20, e la porta solo il cavo tra i piani:

```ncl sample=two-sites
pixelcake> interface 1 access 20 on SW-Piano-1
port 1 on SW-Piano-1 is now an access port in VLAN 20
  SW-Piano-1 now applies VLANs port by port: the ports you did not set are in VLAN 1
pixelcake> interface 1 access 20 on SW-Piano-2
port 1 on SW-Piano-2 is now an access port in VLAN 20
  SW-Piano-2 now applies VLANs port by port: the ports you did not set are in VLAN 1
pixelcake> interface 8 trunk 1 on SW-Piano-1
port 8 on SW-Piano-1 is now a trunk carrying VLANs [1]
pixelcake> interface 8 trunk 1 on SW-Piano-2
port 8 on SW-Piano-2 is now a trunk carrying VLANs [1]
pixelcake> interface 7 trunk 1,20 on SW-Piano-1
port 7 on SW-Piano-1 is now a trunk carrying VLANs [1,20]
pixelcake> interface 7 trunk 1,20 on SW-Piano-2
port 7 on SW-Piano-2 is now a trunk carrying VLANs [1,20]
pixelcake> ping PC-Sede-2 from PC-Sede-1
Pinging PC-Sede-2 (192.168.1.12) from PC-Sede-1...
Ping failed (blocked): request: VLAN 20 does not get through: port 7 on SW-Piano-2, on the only way that carries it, is blocked by spanning tree
  dropped at: SW-Piano-2
```

Il rimedio è quello di una rete vera: ogni trunk dell'anello porta tutte le VLAN a cui serve l'anello.

```ncl continue
pixelcake> interface 8 trunk 1,20 on SW-Piano-1
port 8 on SW-Piano-1 is now a trunk carrying VLANs [1,20]
pixelcake> interface 8 trunk 1,20 on SW-Piano-2
port 8 on SW-Piano-2 is now a trunk carrying VLANs [1,20]
pixelcake> ping PC-Sede-2 from PC-Sede-1
Pinging PC-Sede-2 (192.168.1.12) from PC-Sede-1...
Reply from 192.168.1.12: hops=5 time=0.26ms
```

## Una tempesta di broadcast {#storm}

Lo spanning tree si può spegnere, uno switch alla volta: togli la spunta a «STP attivo» nella finestra, o scrivi `spanning-tree off` nel terminale. Finché uno switch dell'anello partecipa, l'anello viene aperto. Spegnilo anche sull'ultimo e niente lo apre più: la prima trama mandata a tutti gira all'infinito e riempie ogni cavo. È una tempesta di broadcast, e le VLAN che girano nell'anello smettono di funzionare su ogni switch che la tempesta raggiunge. La risposta la dà come motivo:

```ncl sample=two-sites
pixelcake> spanning-tree off on SW-Core
SW-Core: spanning tree is now off
  now: SW-Piano-1 and SW-Filiale are the roots (was SW-Core and SW-Filiale); 1 port is blocked
pixelcake> spanning-tree off on SW-Piano-1
SW-Piano-1: spanning tree is now off
  now: SW-Piano-2 and SW-Filiale are the roots (was SW-Piano-1 and SW-Filiale); 1 port is blocked
pixelcake> ping PC-Sede-2 from PC-Sede-1
Pinging PC-Sede-2 (192.168.1.12) from PC-Sede-1...
Reply from 192.168.1.12: hops=4 time=0.24ms
pixelcake> spanning-tree off on SW-Piano-2
SW-Piano-2: spanning tree is now off
  now: SW-Filiale is the root (was SW-Piano-2 and SW-Filiale); no port is blocked
  warning: loop without spanning tree: broadcast storm on SW-Core, SW-Piano-1, SW-Piano-2
pixelcake> ping PC-Sede-2 from PC-Sede-1
Pinging PC-Sede-2 (192.168.1.12) from PC-Sede-1...
Ping failed (blocked): request: loop without spanning tree: broadcast storm on SW-Core, SW-Piano-1, SW-Piano-2
  dropped at: SW-Piano-1
```

Lo dice anche la finestra di ognuno di quegli switch. Una tempesta c'è solo se qualcuno spegne lo spanning tree: un anello di access point o di hub, senza nessuno switch, non viene giudicato.

## Limiti {#limits}

> [!LIMITS]
> - L'albero è uno solo per tutte le VLAN. PVST+ e MST si possono scegliere in «Modalità STP» e restano scritti, ma il risultato è lo stesso.
> - Il costo viene dalla velocità delle porte: il costo o la priorità scritti su una porta non sono modellati, e nemmeno le protezioni (BPDU guard, root guard, porte edge).
> - Due cavi tra gli stessi due switch non diventano uno solo (aggregazione di cavi): uno dei due è bloccato.
> - L'albero è quello su cui gli switch si sono assestati. Il tempo che ci vuole dopo un guasto è scritto in una nota, e non è simulato.
> - Partecipano solo gli switch. Un anello che passa da un router o da un firewall non viene aperto dallo spanning tree: il pacchetto prende la strada più corta, come [decide il motore](../asking/how-the-engine-decides.md).

## Vedi anche {#see-also}

- [show spanning-tree](../terminal/show.md#show-spanning-tree) e [spanning-tree](../terminal/interfaces-and-vlans.md#spanning-tree) nel terminale.
- [VLAN](vlans.md): porte di accesso e trunk.
- [Modalità presentazione](../asking/presentation.md#failures): i guasti simulati.
