---
title: VLAN
description: Dividere le porte di uno switch in reti che non si vedono, portarne più d'una su un solo cavo, e passare dall'una all'altra.
order: 5
---

Una VLAN (LAN virtuale) divide le porte di uno switch in reti separate. Due dispositivi su porte di VLAN diverse non si raggiungono, anche se stanno sullo stesso switch, finché un router non unisce le due reti. In PixelCake una VLAN è un numero da 1 a 4094, impostato porta per porta sugli switch, e il motore lo applica a ogni pacchetto che segue.

## Porte di accesso e porte trunk {#access-and-trunk}

Ogni porta di uno switch lavora in uno di due modi:

- una porta di **accesso** sta in una VLAN sola. È la porta a cui si collega un dispositivo finale: un PC, una stampante, un access point. Ciò che esce da una porta di accesso non porta etichetta;
- una porta **trunk** trasporta più VLAN su un solo cavo, ogni trama con l'etichetta della sua VLAN, tranne le trame di una VLAN, la VLAN nativa, che passano senza etichetta ([più sotto](#native-vlan)). Unisce due switch, oppure uno switch e un router che serve più VLAN da una porta sola ([più sotto](#router-on-a-stick)). Un trunk elenca le VLAN che trasporta; un trunk con l'elenco vuoto le trasporta tutte.

Per impostare una porta apri la finestra dello switch con un doppio clic, vai nella scheda «Porte» e scegli la porta. In «Modalità della porta» scegli «Access (dispositivo finale)» e scrivi il numero in «VLAN (singola)», oppure scegli «Trunk (tra switch)» e scrivi l'elenco in «VLAN (separate da virgola)», per esempio `10, 20`. Una porta trunk ha anche il campo «VLAN nativa». Non cambia nulla finché non premi «Salva».

## La VLAN 1 e le porte che non hai toccato {#vlan-1}

Uno switch che non ha una VLAN su nessuna porta inoltra tutto così come arriva: tutte le sue porte sono una rete sola. Appena una porta ha una VLAN, lo switch applica le VLAN porta per porta, come fanno gli apparati veri, e ogni porta che nessuno ha impostato diventa una porta di accesso nella VLAN 1. Un trunk con una VLAN nativa diversa da 1 conta come una porta con una VLAN.

È la sorpresa più frequente. Sulla rete di esempio «Ufficio: due reti e un router» metti i due PC nella VLAN 10, una porta alla volta:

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

I due PC si raggiungono di nuovo, ma non raggiungono i server: la porta 8, il cavo verso Router-1, è rimasta nella VLAN 1, e il gateway dei PC sta dall'altra parte. Metti anche quella nella VLAN 10:

```ncl continue
pixelcake> interface 8 access 10 on SW-Office
port 8 on SW-Office is now an access port in VLAN 10
pixelcake> ping Web-01 from PC-1
Pinging Web-01 (192.168.20.10) from PC-1...
Reply from 192.168.20.10: hops=5 time=0.44ms
```

Uno switch, poi, risponde sul proprio indirizzo solo nella VLAN 1: uno switch con tutte le porte in altre VLAN si gestisce da una rete a parte, come SW-Core e SW-Uffici nella rete dell'azienda.

## Un trunk, più VLAN {#trunk}

Nella rete di esempio «Azienda: uffici, Wi-Fi, server e DMZ» le postazioni degli uffici sono nella VLAN 10 e l'access point del Wi-Fi nella VLAN 20, sullo stesso switch, SW-Uffici. Un solo cavo porta le due VLAN a SW-Core: la porta 8 di SW-Uffici è un trunk per le VLAN 10 e 20. SW-Core riceve il trunk sulla sua porta 1 e dà a ciascuna VLAN una porta di accesso verso Router-Core.

![Gli uffici della rete dell'azienda. Router-Core è collegato a SW-Core da due cavi, con le etichette VLAN 10 e VLAN 20. SW-Core è collegato a SW-Uffici da un solo cavo, con l'etichetta Trunk 10, 20. SW-Uffici è collegato a PC-Contabilità, PC-Vendite e alla stampante, e con un cavo VLAN 20 ad AP-Uffici, che ha Portatile-1 e Portatile-2 sul suo Wi-Fi.](../../media/vlans/offices-trunk.it.svg "Gli uffici della rete dell'azienda: tre postazioni nella VLAN 10, il Wi-Fi nella VLAN 20, un trunk tra i due switch.")

`show vlans` elenca ogni VLAN con le porte su cui si trova e i trunk che la trasportano:

```ncl sample=company
pixelcake> show vlans
VLAN   MEMBERS
1      SW-Uffici (ports 5,6,7), SW-Core (ports 2,3,4,5,6), SW-Server (ports 6,7)
10     SW-Uffici (ports 1,2,3; trunk 8), SW-Core (port 7; trunk 1)
20     SW-Uffici (port 4; trunk 8), SW-Core (port 8; trunk 1)
30     SW-Server (ports 1,2,3,4,5,8)
```

Togli la VLAN 20 dal trunk e il Wi-Fi resta isolato dal resto della rete. Il motivo nomina la porta; i portatili perdono anche l'indirizzo, perché le loro richieste viaggiano nella VLAN 20 verso il server DHCP di Router-Core:

```ncl continue
pixelcake> interface 8 trunk 10 on SW-Uffici
port 8 on SW-Uffici is now a trunk carrying VLANs [10]
pixelcake> ping Web-Gestionale from AP-Uffici
Pinging Web-Gestionale (192.168.30.30) from AP-Uffici...
Ping failed (blocked): request: VLAN 20 does not leave through port 8 on SW-Uffici: it is a trunk carrying VLANs [10]
  dropped at: SW-Uffici
pixelcake> ping Web-Gestionale from Portatile-1
Pinging Web-Gestionale (192.168.30.30) from Portatile-1...
Ping failed (error): request: Portatile-1 has no address: no DHCP server answers on its network
pixelcake> interface 8 trunk 10,20 on SW-Uffici
port 8 on SW-Uffici is now a trunk carrying VLANs [10,20]
pixelcake> ping Web-Gestionale from Portatile-1
Pinging Web-Gestionale (192.168.30.30) from Portatile-1...
Reply from 192.168.30.30: hops=7 time=3.6ms
```

## La VLAN nativa di un trunk {#native-vlan}

Su un trunk le trame di una VLAN attraversano il cavo senza etichetta: è la VLAN nativa. È la VLAN 1, a meno che la porta non ne scelga un'altra, nel campo «VLAN nativa» della finestra di una porta trunk (vuoto vale VLAN 1), oppure con `interface <n> native <vlan>` nel terminale. Una trama che entra in un trunk senza etichetta finisce nella VLAN nativa di quel trunk; se il trunk non trasporta quella VLAN, la trama viene scartata, e il motivo dice `untagged traffic … is not carried`. I trunk della rete dell'azienda tengono la VLAN 1 come nativa e trasportano solo le VLAN 10 e 20, quindi nessuna trama li attraversa senza etichetta.

Una trama senza etichetta non dice da quale VLAN viene, perciò i due capi di un cavo devono avere la stessa VLAN nativa. Se non ce l'hanno, una trama che esce senza etichetta da un capo viene messa dall'altro capo nella sua VLAN nativa: cambia VLAN, come sugli switch veri, e la risposta lo segnala con una nota. Dai al trunk di SW-Uffici la VLAN nativa 20 e all'altro capo, su SW-Core, la VLAN nativa 10, e il Wi-Fi della VLAN 20 arriva su SW-Core nella VLAN 10:

```ncl sample=company
pixelcake> interface 8 native 20 on SW-Uffici
port 8 on SW-Uffici: native VLAN is now 20
  warning: port 1 on SW-Core, at the other end, puts untagged frames in VLAN 1: they change VLAN on this cable
pixelcake> interface 1 native 10 on SW-Core
port 1 on SW-Core: native VLAN is now 10
  warning: port 8 on SW-Uffici, at the other end, puts untagged frames in VLAN 20: they change VLAN on this cable
pixelcake> trace Web-Gestionale from AP-Uffici
Tracing route to Web-Gestionale (192.168.30.30) from AP-Uffici:
  1  ○ AP-Uffici (AccessPoint)
  2  ○ SW-Uffici (Switch)  — VLAN 20
  3  ✗ SW-Core (Switch)  — VLAN 10 does not leave through port 8 on SW-Core: it is an access port in VLAN 20
  note: native VLAN mismatch between port 8 on SW-Uffici (VLAN 20) and port 1 on SW-Core (VLAN 10): untagged frames change VLAN
Trace failed (blocked): VLAN 10 does not leave through port 8 on SW-Core: it is an access port in VLAN 20
pixelcake> show vlans
VLAN   MEMBERS
1      SW-Uffici (ports 5,6,7), SW-Core (ports 2,3,4,5,6), SW-Server (ports 6,7)
10     SW-Uffici (ports 1,2,3; trunk 8), SW-Core (port 7; trunk 1)
20     SW-Uffici (port 4; trunk 8), SW-Core (port 8; trunk 1)
30     SW-Server (ports 1,2,3,4,5,8)
  SW-Uffici port 8 is a trunk with native VLAN 20
  SW-Core port 1 is a trunk with native VLAN 10
```

La trama dell'access point esce da SW-Uffici senza etichetta, come VLAN 20, e SW-Core la prende nella VLAN 10, dove il gateway del Wi-Fi non c'è. Il terminale lo ha segnalato a ogni cambio di VLAN nativa qui sopra, nominando la porta all'altro capo e la VLAN in cui quella porta mette le trame senza etichetta. `show vlans` elenca, sotto le VLAN, ogni trunk con una VLAN nativa diversa da 1. Anche la finestra lo dice, sotto il campo: lo switch dall'altra parte del cavo deve usare la stessa VLAN nativa. Per rimettere a posto, dai ai due capi la stessa VLAN nativa, oppure lascia vuoto il campo su entrambi.

## Da una VLAN all'altra {#between-vlans}

Due VLAN sono due reti. Un pacchetto passa dall'una all'altra solo attraverso un router, o un firewall, con un indirizzo in ciascuna: su una porta per ogni VLAN, oppure su una porta sola con una sottointerfaccia per ciascuna ([più sotto](#router-on-a-stick)). Ognuno di quegli indirizzi è il gateway dei dispositivi della sua VLAN. Nella rete dell'azienda Router-Core ha la porta 1 sulla VLAN 10 (192.168.10.1), la porta 2 sulla VLAN 20 (192.168.20.1) e la porta 3 sulla VLAN 30, quella dei server (192.168.30.1).

Un `trace` mostra le due cose: la VLAN in cui viaggia il pacchetto a ogni switch, e la rotta che prende il router.

```ncl sample=company
pixelcake> trace Web-Gestionale from PC-Vendite
Tracing route to Web-Gestionale (192.168.30.30) from PC-Vendite:
  1  ○ PC-Vendite (PC)
  2  ○ SW-Uffici (Switch)  — VLAN 10
  3  ○ SW-Core (Switch)  — VLAN 10
  4  ○ Router-Core (Router)  — routed: 192.168.30.0/24 is on port 3
  5  ○ SW-Server (Switch)  — VLAN 30
  6  ● Web-Gestionale (Server)
Trace complete: destination reached.
```

Gli indirizzi delle porte di un router sono spiegati in [Indirizzi e gateway](addresses.md#router-ports).

### Un cavo per tutte le VLAN: il router on a stick {#router-on-a-stick}

Router-Core ha una porta, e un cavo, per ciascuna delle sue tre VLAN. Un cavo solo può bastare per tutte: quello che va da una porta del router a un trunk dello switch, con una sottointerfaccia per ogni VLAN su quella porta. Una sottointerfaccia prende il nome dalla sua VLAN, `1.10` per la VLAN 10 sulla porta 1, e ha un indirizzo suo, il gateway dei dispositivi della sua VLAN. Una trama che arriva alla porta con l'etichetta di una VLAN va alla sottointerfaccia di quella VLAN; una trama senza etichetta va all'indirizzo della porta stessa. Ciò che una sottointerfaccia manda esce dalla porta con l'etichetta della sua VLAN. Le sottointerfacce di una porta si creano nella finestra del router, o di un firewall, sotto la porta, in «Sottointerfacce» ([Porte e schede di rete](ports-and-cards.md#subinterfaces)), oppure nel terminale con `interface 1.10 ip <address>` ([riferimento](../terminal/interfaces-and-vlans.md#subinterfaces)).

La piccola rete di questo esempio ha un router, R-1, e uno switch, SW-1, uniti da un solo cavo che va dalla porta 1 di R-1 alla porta 24 di SW-1, un trunk per tutte le VLAN. PC-1 e PC-2 sono nella VLAN 10 e prendono l'indirizzo dal server DHCP della sottointerfaccia 1.10; PC-3 è nella VLAN 20, Server-1 nella VLAN 30. La porta 1 ha anche un indirizzo suo, 192.168.1.1, la rete da cui si gestisce SW-1; la porta 2 va verso Internet. `show interfaces` elenca ogni sottointerfaccia sotto la sua porta, con `via port 1` nella colonna del cavo:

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

Il pacchetto attraversa SW-1 due volte, sullo stesso cavo: sale al router nella VLAN 10 e ridiscende nella VLAN 30. Due cose vanno storte spesso. La prima è una VLAN senza sottointerfaccia: il router scarta ciò che gli arriva con l'etichetta di quella VLAN.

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

La prima impostazione di una sottointerfaccia che non c'è la crea, come dice l'ultima riga.

La seconda è un trunk che non trasporta una VLAN del router. Qui la richiesta di PC-3 arriva a R-1, che ha una strada per Server-1, ma lo switch rifiuta la trama che R-1 rimanda giù nella VLAN 30. Allora il router manda un errore a PC-3, e il ping lo stampa per primo ([che cosa stampa un ping fallito](../terminal/asking.md#ping)):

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

Anche qui conta la VLAN nativa. Il router legge una trama senza etichetta come traffico della porta 1, mai di una sottointerfaccia. Se il trunk di SW-1 manda la VLAN 30 senza etichetta, le trame di Server-1 arrivano alla porta 1, il cui indirizzo non è il loro gateway, e il terminale avvisa che la sottointerfaccia 1.30 non le riceve più:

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

La porta di un firewall accetta sottointerfacce allo stesso modo, ciascuna con la sua zona di sicurezza. Una sottointerfaccia non può stare nella stessa rete di un'altra interfaccia del suo dispositivo: un indirizzo che la metterebbe sulla rete di una porta, di una scheda o di un'altra sottointerfaccia viene rifiutato, nella finestra come nel terminale.

## Le VLAN che un dispositivo conosce {#device-vlans}

Oltre alla VLAN di ogni porta, un dispositivo ha un suo elenco di VLAN, nel gruppo VLAN della scheda «Generale» della sua finestra:

- su uno switch sono le VLAN che lo switch conosce: le trame di ogni altra VLAN vengono scartate. L'elenco vuoto vuol dire tutte;
- su ogni altro dispositivo sono le VLAN che la sua interfaccia accetta con l'etichetta, su una porta trunk. L'elenco vuoto vuol dire solo traffico senza etichetta. Un dispositivo che dichiara delle VLAN va collegato a una porta di una di esse.

Nella maggior parte dei disegni non serve: basta la VLAN delle porte. Un router che serve più VLAN da una porta sola lo fa con le sottointerfacce ([più sopra](#router-on-a-stick)), che gli danno un indirizzo in ciascuna. Nel terminale l'elenco si cambia con `add vlan` e `remove vlan` ([riferimento](../terminal/interfaces-and-vlans.md#device-vlans)).

## Un nome per le VLAN {#names}

Una VLAN può avere un nome, dato una volta per tutto il progetto. In Impostazioni → Rete, sotto «VLAN del progetto», la tabella elenca le VLAN che il canvas usa: scrivi un nome accanto a ciascuna, oppure aggiungine un'altra con «Aggiungi VLAN», poi salva. Il nome compare allora accanto al numero ovunque la finestra di uno switch o di una porta lo mostri, come `VLAN 10 «Uffici»`. Il terminale e i motivi del motore restano sui numeri.

Le reti di esempio portano con sé i nomi delle loro VLAN.

## Nel terminale {#in-the-terminal}

| Per | Scrivi |
|---|---|
| vedere ogni VLAN e dove si trova | `show vlans` |
| vedere le porte di uno switch, con la VLAN di ciascuna | `show interfaces SW-Uffici` |
| mettere una porta in una VLAN | `interface 3 access 10 on SW-Uffici` |
| fare di una porta un trunk | `interface 8 trunk 10,20 on SW-Uffici` |
| scegliere la VLAN nativa di un trunk | `interface 8 native 10 on SW-Uffici` |
| riportare una porta come era | `interface 3 default on SW-Uffici` |
| dare una sottointerfaccia a una porta di router | `interface 1.10 ip 192.168.10.1/24 on R-1` |
| eliminare una sottointerfaccia | `remove interface 1.10 from R-1` |

Ogni comando, con le sue opzioni e altri esempi, è in [Interfacce e VLAN](../terminal/interfaces-and-vlans.md).

## Limiti {#limits}

> [!LIMITS]
> - Da una VLAN all'altra si passa solo attraverso un router o un firewall, con una porta in ciascuna VLAN oppure con una sottointerfaccia per ciascuna su una porta sola. Uno switch non instrada: lo switch di livello 3, con un indirizzo in ognuna delle sue VLAN, non è modellato.
> - Una sottointerfaccia ha il numero della sua VLAN: la porta 1.10 è la VLAN 10, e non si può creare una sottointerfaccia 1.100 per la VLAN 10. Un cavo si collega alla porta, mai a una sottointerfaccia. Le sottointerfacce contano solo su router e firewall.
> - La VLAN nativa si sceglie solo sui trunk degli switch. Su una porta di router o di firewall una trama senza etichetta appartiene all'indirizzo della porta stessa: lì non c'è una VLAN nativa da scegliere.
> - Lo [spanning tree](spanning-tree.md) è un albero solo per tutte le VLAN, senza un albero per ogni VLAN: una VLAN che passa soltanto da un cavo bloccato resta tagliata fuori, e la risposta lo dice.
> - Non ci sono l'apprendimento degli indirizzi MAC, VTP o GVRP, la VLAN voce, le VLAN private, la doppia etichetta.
