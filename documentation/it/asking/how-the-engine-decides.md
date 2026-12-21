---
title: "Come decide il motore"
description: "Il percorso di un pacchetto salto per salto, al livello 3 e al livello 2, i motivi che dà quando si ferma, gli errori che i router rimandano indietro, traceroute, e che cosa non è simulato."
order: 2
---

Il motore è la parte di PixelCake che risponde a una domanda come "PC-1 raggiunge Web-01?". Riceve il disegno (dispositivi, cavi e tutto ciò che è impostato su di loro) e segue un pacchetto dal mittente alla destinazione, un dispositivo alla volta. Guarda che cosa farebbe ciascun dispositivo del pacchetto, e la risposta è il punto in cui il pacchetto arriva o il punto in cui si ferma, con il motivo.

Lo stesso motore risponde al [pannello della simulazione](simulation-panel.md), alla [presentazione](presentation.md) e al terminale ([ping, trace e gli altri comandi](../terminal/asking.md)). Non guarda mai lo schermo e non ricorda nulla da una domanda all'altra: lo stesso disegno e la stessa domanda danno sempre la stessa risposta.

## Prima che il pacchetto parta {#before}

Cinque cose si decidono prima del primo salto.

1. **Gli indirizzi da DHCP.** Una scheda di rete impostata per prendere l'indirizzo da un server DHCP ha l'indirizzo che le viene assegnato. Il motore lo ricava dal disegno, sempre allo stesso modo. Una scheda che non ne riceve nessuno resta senza indirizzo, e la risposta dice perché: [una scheda che non ne riceve](../services/dhcp.md#no-address).
2. **I nomi.** Nel terminale un nome di host può prendere il posto di un dispositivo. Il motore chiede prima al server DNS del mittente, con una richiesta e una risposta che viaggiano come qualunque altro pacchetto, e solo dopo manda la domanda vera all'indirizzo trovato. Il pannello e la presentazione scelgono i dispositivi dai menu e non usano nomi: [una ricerca](../services/dns.md#lookup).
3. **Le due estremità esistono e hanno un indirizzo.** Senza, la risposta è `error` e dice quale dispositivo non ce l'ha (`PC-1 has no IP address configured`).
4. **L'indirizzo non è in conflitto.** Quando l'indirizzo a cui va la domanda è anche su un altro dispositivo, e i due possono incontrarsi, nessuno può dire quale dei due risponde: la risposta è `error`, e nomina l'indirizzo e i dispositivi (`address conflict: 192.168.20.10 is on both Web-01 and Mail-01, so the answer cannot be trusted`). Vale lo stesso per l'indirizzo da cui parte il mittente, e per un inoltro che manda il pacchetto a un indirizzo così. [Due dispositivi con lo stesso indirizzo](../building/addresses.md#conflicts) dice quali indirizzi entrano in conflitto.
5. **Un cavo le unisce.** Il motore cerca una qualunque catena di cavi tra i due dispositivi, come sono disegnati. Se non c'è, la risposta è `unreachable` (`no physical path between PC-1 and Web-01`). Un cavo tagliato da un [guasto simulato](#failures) resta disegnato: allora il pacchetto si ferma, e il motivo è il cavo.

Un dispositivo spento non manda nulla. Se è spento il mittente, la domanda si ferma su di lui (`PC-1 is down`).

## Salto per salto {#hop-by-hop}

Il cammino alterna due tipi di passo.

- In un dispositivo che lavora al livello 3 (il mittente, un router, un firewall) il motore **decide**: dove deve andare ora questo pacchetto? Cerca la rotta, applica il firewall e la traduzione degli indirizzi, e trova l'indirizzo successivo.
- Tra due dispositivi di livello 3 il motore **consegna**: porta il pacchetto a quell'indirizzo attraverso ciò che sta in mezzo, switch e access point, VLAN per VLAN, e controlla ogni porta e ogni cavo lungo la strada.

Poi decide di nuovo nel dispositivo dove la consegna è finita, finché la destinazione risponde, qualcosa scarta il pacchetto, oppure il pacchetto torna a un router che ha già attraversato (`routing loop: the packet comes back to Router-1`).

```ncl sample=office
pixelcake> trace Web-01 from PC-1
Tracing route to Web-01 (192.168.20.10) from PC-1:
  1  ○ PC-1 (PC)
  2  ○ SW-Office (Switch)
  3  ○ Router-1 (Router)  — routed: 192.168.20.0/24 is on port 2
  4  ○ SW-Servers (Switch)
  5  ● Web-01 (Server)
Trace complete: destination reached.
```

Ogni riga è un dispositivo attraversato dal pacchetto: `○` passato oltre, `●` consegnato, `✗` scartato. Dopo il trattino c'è ciò che il dispositivo ha fatto. PC-1 ha deciso che Web-01 è fuori dalla sua rete e ha mandato il pacchetto al gateway; la consegna ha attraversato SW-Office; Router-1 ha deciso che 192.168.20.0/24 sta sulla sua porta 2; la consegna ha attraversato SW-Servers e ha raggiunto Web-01.

Al livello 3 è la tabella di instradamento a dire quale indirizzo viene dopo, e tra due rotte non sceglie nessuna metrica. Al livello 2 il motore prende la catena di cavi più corta che funziona; dove gli switch sono chiusi ad anello è lo [spanning tree](../building/spanning-tree.md) a lasciarne una, come si spiega [più avanti](#layer-2). La velocità di una porta conta solo lì, per il costo della strada verso la radice; le etichette dei cavi non contano.

## Al livello 3 {#layer-3}

Un dispositivo che lavora al livello 3 decide in quest'ordine: se il pacchetto è per lui o per un server che pubblica, quale rotta prendere, che cosa dice il firewall, e con quale indirizzo di partenza esce il pacchetto. Il mittente non viene filtrato e non traduce ciò che manda lui stesso, e un firewall non filtra un pacchetto indirizzato al firewall stesso.

### La rotta {#route}

Il dispositivo cerca la destinazione nella sua tabella di instradamento. Le voci sono di tre tipi:

- **collegata**: una rete in cui sta una delle sue porte, sottointerfacce o schede con un indirizzo;
- **statica**: una rotta scritta su un router o su un firewall;
- **predefinita**: il gateway di una scheda di rete, il gateway di un router, o una rotta scritta verso `default`.

Vince la voce più specifica. A parità di lunghezza una rete collegata batte una rotta statica, e una rotta statica batte la predefinita. Di due rotte verso la stessa rete si usa la prima scritta, e le altre sono [rotte di riserva](../services/routes.md#backup). Una rotta che esce da una porta spenta non si usa. La tabella è spiegata in [la tabella di instradamento](../services/routes.md#routing-table).

Quando non c'è nessuna voce, il pacchetto si ferma qui e il motivo dice quale dispositivo e che cosa manca: `no default gateway configured on PC-1`, oppure `Router-1 has no route to 192.168.30.11`. Una rotta il cui prossimo salto non sta in nessuna rete del dispositivo non porta da nessuna parte: viene saltata, come fa un router vero, e decide la voce successiva, una rotta di riserva o la rotta predefinita, con una nota. Se era l'unica strada, il pacchetto si ferma lì con quel motivo: `Router-1 cannot use the route 192.168.30.0/24 via 172.16.0.1: that address is on none of its networks`. Quando l'unica strada esce da una porta spenta, il motivo è quella porta: `port 2 on Router-1 is disabled`. Un router lungo la strada che ferma un pacchetto per uno di questi motivi lo dice al mittente, con l'errore [rete irraggiungibile](#who-sends); un mittente che non ha una via d'uscita se ne accorge da solo.

Trovato l'indirizzo successivo, il motore cerca il dispositivo che risponde per quell'indirizzo sulla rete del mittente. Se non c'è, il motivo dice che cosa c'è al suo posto: `PC-1 uses gateway 192.168.10.99, but Router-1 port 1 on its network is 192.168.10.1`. Vedi [il gateway](../building/addresses.md#gateway).

### Le rotte di riserva {#backup-route}

Una rotta viene ritirata quando l'interfaccia da cui esce non ha più nessun cavo che funzioni: ogni cavo è tagliato, o il dispositivo all'altro capo di ciascuno è spento (i due [guasti simulati](#failures)), o l'interfaccia all'altro capo è spenta; oppure quando è spenta la porta stessa. La rotta successiva verso quella destinazione prende il suo posto. Una linea che cade è caduta per i dispositivi a tutti e due i suoi capi, come un collegamento vero perde il segnale da entrambe le parti. Quando a essere caduta è la linea, e non la porta stessa spenta, la risposta porta una nota:

```text
note: R-HQ: the route 192.168.2.0/24 via 10.0.0.2 is unusable (link R-HQ–R-Branch is down), the route 192.168.2.0/24 via 10.0.1.2 is used instead
```

Due casi tengono la rotta principale. Una rete a cui il dispositivo è collegato con un cavo guasto non viene cercata altrove: la connessione rotta è la risposta. (Una porta spenta non è un guasto: la sua rete esce dalla tabella, e una rotta meno specifica, per esempio quella predefinita, può prenderne il traffico.) E un prossimo salto che si spegne dietro uno switch non fa cadere l'interfaccia, quindi la rotta resta e il pacchetto si perde lì, come con una semplice rotta statica.

### Il firewall {#firewall}

Un firewall che un pacchetto attraversa (non uno che lo manda, non uno a cui è indirizzato) decide prima che il pacchetto prosegua. Lo stesso fa un router che ha delle regole, la sua lista di accesso: le legge allo stesso modo, e non ha zone.

1. **Le regole**, dall'alto in basso. La prima regola attiva che corrisponde per servizio, partenza e destinazione decide se permettere o negare. Una regola che nomina una zona ha bisogno che il cavo sia assegnato a una porta che sta in una zona, perché la zona appartiene alla porta: altrimenti la regola viene saltata, con una nota.
2. **La politica delle zone**, quando nessuna regola corrisponde. Un nuovo flusso verso una zona più fidata viene negato: `untrust → trust`, `untrust → dmz` e `dmz → trust`. Tutto il resto è permesso. La politica ha bisogno della zona di entrambi i lati, e un cavo non assegnato a nessuna porta, o assegnato a una porta senza zona, non ne ha. Lì un firewall con una regola attiva chiude la sua lista come fa un router: ciò che nessuna regola permette viene bloccato, e il motivo dice perché le zone non hanno potuto decidere (`firewall FW-Edge: no rule allows it, and the zone policy cannot decide: port 2 is in no zone`), con le regole saltate per questo, se ce ne sono. Un firewall senza regole attive permette, con una nota. Un router non ha zone: la sua lista finisce con un divieto implicito, come sui router veri, e quindi ciò che nessuna regola permette viene bloccato (`router Router-Core: no rule allows it`). Un router senza regole, o con tutte spente, lascia passare tutto.
3. **Le risposte.** Un firewall ricorda i flussi che ha lasciato passare lui stesso. La risposta a uno di questi flussi lo attraversa, qualunque cosa dicano le regole su un nuovo flusso in quel verso. Una risposta che torna per un'altra strada, attraverso un firewall che la richiesta non ha attraversato, per quel firewall è un pacchetto nuovo: decidono le sue regole e le sue zone, e quando la negano il motivo finisce con `and it never saw the request`.

```ncl sample=site
pixelcake> show rules FW-Edge
RULES of FW-Edge (the first that matches decides)
   1  allow web    from untrust            to 172.16.0.10
  then the zone policy: untrust → trust, untrust → dmz and dmz → trust denied, the rest allowed
  without a zone on both sides (a link not attached to a port, a port in no zone): what no rule allows is blocked
  the reply to a flow it allowed passes
pixelcake> ping Srv-Interno from Web-Pubblico
Pinging Srv-Interno (192.168.20.10) from Web-Pubblico...
Request timed out.
Ping failed (blocked): request: firewall FW-Edge: no rule matches, zone policy dmz → trust denied
  dropped at: FW-Edge
pixelcake> ping Web-Pubblico from PC-Uffici-1
Pinging Web-Pubblico (172.16.0.10) from PC-Uffici-1...
Reply from 172.16.0.10: hops=6 time=0.84ms
  note: request: firewall FW-Edge: no rule matches, zone policy trust → dmz allowed
  note: reply: firewall FW-Edge: no rule matches, zone policy dmz → trust allowed (reply to an allowed flow)
```

Le regole e la politica sono in [Firewall](../services/firewall.md): [zone](../services/firewall.md#zones), [politica delle zone](../services/firewall.md#policy), [regole](../services/firewall.md#rules) e [risposte](../services/firewall.md#replies).

### La traduzione degli indirizzi {#nat}

Un router o un firewall può cambiare gli indirizzi di un pacchetto, nell'ordine che dà un senso alle sue regole. Un pacchetto indirizzato al dispositivo viene prima mandato all'indirizzo che un [inoltro](../services/nat.md#forwards) indica. Il firewall vede allora la destinazione vera e la partenza vera. Per ultimo, un nuovo flusso che esce da una porta con il [NAT in uscita](../services/nat.md#source-nat) prende l'indirizzo di quella porta, e il dispositivo ricorda il flusso per tradurre indietro la risposta.

Un simbolo Cloud il cui nome contiene Internet non trasporta indirizzi privati. Un pacchetto che arriva lì con un indirizzo di partenza o di destinazione privato si ferma, e il motivo dice quale dei due e che cosa avrebbe dovuto tradurlo: [Internet non trasporta indirizzi privati](../services/nat.md#private). Un pacchetto che esce dal simbolo verso una destinazione privata si ferma lì allo stesso modo, con lo stesso motivo, chiunque l'abbia mandato: un PC esterno che ha come gateway l'indirizzo del simbolo, o il simbolo stesso quando ha un indirizzo. Quando Internet è di mezzo, un dispositivo dietro il NAT viene raggiunto al suo indirizzo pubblico se ne ha uno, altrimenti all'indirizzo con cui un inoltro lo pubblica, e una nota lo dice.

```ncl sample=site
pixelcake> browse Web-Pubblico from PC-Remoto
Browsing Web-Pubblico (203.0.113.1) from PC-Remoto...
  ✓ HTTP request: PC-Remoto → Web-Pubblico
  ✓ HTTP response: Web-Pubblico → PC-Remoto
Page received from Web-Pubblico
  note: HTTP request: Web-Pubblico is behind NAT: reached at 203.0.113.1, where FW-Edge publishes it (port forward 1)
  note: HTTP request: Internet is not simulated: traffic assumed to pass
  note: HTTP request: firewall FW-Edge: allowed by rule 1 (allow web from untrust to 172.16.0.10)
  note: HTTP response: firewall FW-Edge: no rule matches, zone policy dmz → untrust allowed
  note: HTTP response: Internet is not simulated: traffic assumed to pass
pixelcake> ping Web-Pubblico from PC-Remoto
Pinging Web-Pubblico (172.16.0.10) from PC-Remoto...
Request timed out.
Ping failed (blocked): request: Internet does not carry private addresses: 172.16.0.10 is not reachable from outside: no port forward publishes it for ping
  dropped at: Internet
```

Per il web c'è un inoltro e per il ping no: lo stesso server si raggiunge con una domanda e non con l'altra. Regole e inoltri nominano un [servizio](../services/firewall.md#rules): ping, web, email o DNS.

## Al livello 2 {#layer-2}

La consegna cerca il dispositivo che risponde per l'indirizzo successivo sulla rete del mittente. Parte lungo i cavi e li percorre in ampiezza, nell'ordine in cui i cavi sono stati disegnati, così che **si prende la catena di cavi più corta che funziona**. A parità di lunghezza si prende quella trovata per prima. Una porta spenta, un cavo tagliato o una VLAN che non passa vengono aggirati quando il disegno offre un'altra strada. Tra switch chiusi ad anello la catena da prendere è una sola: lo [spanning tree](../building/spanning-tree.md) blocca le porte che chiuderebbero l'anello, e un cavo bloccato a una delle due estremità non porta nulla. L'albero è quello del disegno così com'è, guasti compresi: con un cavo dell'anello tagliato, la porta bloccata è aperta. Dove lo spanning tree è spento su tutti gli switch di un anello non c'è niente che lo apra: è una [tempesta di broadcast](../building/spanning-tree.md#storm), e ogni trama nelle sue VLAN viene scartata.

A ogni cavo il motore controlla, in quest'ordine:

1. **Il cavo e il dispositivo all'altro capo.** Un cavo tagliato da un guasto simulato, o un dispositivo spento, non porta nulla.
2. **La porta da cui esce è accesa.** `port 1 on SW-Office is disabled`.
3. **La VLAN può uscire da quella porta.** Su uno switch che applica le VLAN, una porta di accesso lascia uscire solo la sua VLAN, e un trunk solo quelle che trasporta: `VLAN 10 does not leave through port 2 on SW-Office: it is in the default VLAN 1`. Vedi [VLAN](../building/vlans.md) e, per la regola sulle porte che nessuno ha toccato, [la VLAN 1](../building/vlans.md#vlan-1).
4. **Un router o un firewall senza indirizzi sulle porte** lascia passare il pacchetto, e un firewall di questo tipo applica comunque le sue regole e la sua politica delle zone tra le due porte attraversate.
5. **La porta a cui arriva è accesa.**
6. **Il dispositivo che raggiunge.** Uno switch o un access point prende la trama se la VLAN può entrare da quella porta, e la ricerca prosegue da lui. Un router con indirizzi sulle porte non porta mai una trama per altri: risponde se l'indirizzo è quello della porta a cui arriva il cavo (uno qualunque dei suoi, quando l'estremità del cavo non è assegnata a nessuna porta), altrimenti la ricerca non passa da lui. Lo stesso vale per un dispositivo finale. Su una porta di router con [sottointerfacce](../building/vlans.md#router-on-a-stick) è l'etichetta VLAN della trama a dire a quale arriva, e una trama senza etichetta arriva alla porta stessa. La trama viene rifiutata lì quando la porta non ha una sottointerfaccia per la sua etichetta (`R-1 has no sub-interface for VLAN 20 on port 1`), quando quella sottointerfaccia è spenta (`port 1.20 on R-1 is disabled`), o quando la trama non ha etichetta e la porta non ha un indirizzo suo (`port 1 on R-1 has no address for untagged traffic`).

L'estremità di un cavo è assegnata a una porta o a una scheda di rete del suo dispositivo ([le due estremità](../building/cables.md#ends)). Le regole che appartengono a una porta, come il suo stato, la sua VLAN e la sua zona, si applicano solo quando questo è noto. Un'estremità non assegnata viene accettata, e la risposta porta una nota: `link A–B has no port binding…: per-port rules skipped`. Su un firewall con regole la zona di quell'estremità non è nota, quindi lì ciò che nessuna regola permette viene bloccato (il punto 2 del [firewall](#firewall)).

Quando nessuno risponde per l'indirizzo, il motore guarda prima se la colpa è dello spanning tree o di una tempesta: rifà la ricerca come se non ci fossero, e se così il pacchetto passa, il motivo sono loro (`VLAN 20 does not get through: port 7 on SW-2, on the only way that carries it, is blocked by spanning tree`). Altrimenti una porta bloccata non è mai il motivo. Se la colpa non è loro, il motivo è la prima cosa che ha fermato il pacchetto sulla catena di cavi più corta verso il dispositivo che avrebbe dovuto rispondere. Ciò che l'ha fermato su un ramo laterale non dice nulla sulla strada fin lì. Quando non l'ha fermato nulla, il motivo è ciò che non va nella rete: il dispositivo è su un'altra rete e in mezzo non c'è un router (`no router between subnets 192.168.10.0 and 192.168.20.0 — L2 devices cannot route`), oppure un dispositivo finale sta in mezzo (`PC-2 is an end device: it does not forward traffic for others`), oppure un router sta tra due dispositivi indirizzati nella stessa rete (`… a router does not pass traffic within one network`), oppure nessuno ha quell'indirizzo.

## Chi inoltra che cosa {#who-forwards}

Ciò che un dispositivo fa del traffico che non è per lui dipende da che cos'è.

| Dispositivo | In transito |
|---|---|
| Router, firewall con indirizzi sulle porte | instrada con la sua tabella, e non fa mai passare traffico dentro una rete sola |
| Switch, access point, e ogni altro dispositivo costruito con delle porte | collega dentro una rete sola, VLAN per VLAN |
| Router, firewall **senza** indirizzi sulle porte | trasparente: lascia passare il traffico (un firewall applica comunque le sue regole e la sua politica delle zone tra le due porte); non si verifica nulla, e una nota lo dice |
| Simbolo Internet o Cloud, bilanciatore di carico | non simulato: si assume che lasci passare il traffico, con una nota |
| PC, server e altri dispositivi finali | nulla: un dispositivo finale non porta traffico per altri |

Un simbolo Cloud il cui nome non contiene Internet (la rete di un operatore, una linea privata) porta tutto ciò che lo attraversa, indirizzi privati compresi.

## Flussi: più di un pacchetto {#flows}

Una domanda è raramente un pacchetto solo. Il motore trasforma ogni tipo di traffico in **tratti**, ciascuno un pacchetto che va in un verso, e segue ogni tratto come sopra. I tratti si valutano in ordine e la valutazione si ferma alla prima che fallisce: il motivo ne porta il nome (`request:`, `HTTP response:`, `fetch request:`).

| Traffico | Tratti | Per un firewall è |
|---|---|---|
| Ping | richiesta, poi risposta | ping |
| Pagina web | richiesta HTTP, poi risposta HTTP | web |
| Download di un file | richiesta del file, poi dati del file | web |
| Email | invio SMTP al server di posta del mittente; poi il destinatario la prende dal suo: richiesta, poi risposta che porta la posta | email |

- **Una risposta è un pacchetto a sé.** Parte solo se la richiesta è arrivata, torna all'indirizzo da cui la richiesta sembrava venire, e prende la strada che le dicono le sue tabelle. Può prendere un'altra strada rispetto alla richiesta, e può fallire dove la richiesta non ha fallito. Un firewall che ha visto la richiesta la lascia passare perché risponde a un flusso che ha permesso; un firewall che la richiesta non ha attraversato la giudica come un pacchetto nuovo. I dispositivi NAT lungo la strada la traducono indietro.
- **Un'email la va a prendere il destinatario.** Il mittente la consegna al suo server di posta. Poi il destinatario la prende dal suo: una richiesta al server, e la risposta che gli riporta la posta per la sua strada, come torna una pagina. Nessun server spinge la posta fino a una scrivania, quindi la posta arriva a un destinatario dove questo può aprire un flusso verso il suo server: un host in una DMZ, che la politica delle zone tiene lontano dall'interno, non riceve posta da un server interno. Quali server, lo decide la modalità email in Impostazioni → Rete, gruppo «Simulazione», campo «Modalità email (SMTP)». «Server di posta interno» usa, per ciascuna delle due estremità, il server di posta con meno cavi da essa, contati sul disegno; quando i server sono due, il primo ritrasmette la posta al secondo (`SMTP relay`), e la spinge, come fa la posta fra server. «Cloud (M365, Gmail…)» usa la casella di un fornitore su Internet, oltre il simbolo Internet più vicino: il pacchetto va a un indirizzo di fuori che nessun dispositivo ha, il più alto libero della rete pubblica accanto al simbolo (203.0.113.254 nella rete «Sede»), viene instradato come tutto ciò che va su Internet, e il simbolo lo prende, con una nota. Un simbolo che ha un indirizzo suo lo riceve a quell'indirizzo. Un disegno senza simbolo Internet usa il simbolo Cloud più vicino, oppure un dispositivo che nel nome ha Internet, Cloud, WAN o ISP come parola a sé (`ISP-Router`, `R-WAN`, `WAN1`, ma non `Display-1`). «Auto (rileva automaticamente)» preferisce il server di posta e ripiega sul cloud, con una nota. Un'email a un server di posta si consegna e nessuno la va a prendere; un'email da un server si va soltanto a prendere.
- **Una pagina da un dispositivo che non è un server** si segue lo stesso, con una nota.

```ncl sample=office
pixelcake> mail PC-2 from PC-1
Mailing PC-2 (192.168.10.12) from PC-1...
  ✓ SMTP submit: PC-1 → Mail-01
  ✓ fetch request: PC-2 → Mail-01
  ✓ fetch reply: Mail-01 → PC-2
Mail delivered to PC-2
```

Siccome una risposta si valuta a parte, un ping può fallire dove un `trace` verso lo stesso dispositivo riesce. Nella rete delle due sedi, togli al router della filiale le rotte che tornano alla sede: la richiesta arriva, e la risposta non trova la strada del ritorno.

```ncl sample=two-sites
pixelcake> remove route 192.168.1.0/24 from R-Filiale
R-Filiale: 2 routes to 192.168.1.0/24 removed
pixelcake> trace PC-Filiale-1 from PC-Sede-1
Tracing route to PC-Filiale-1 (192.168.2.11) from PC-Sede-1:
  1  ○ PC-Sede-1 (PC)
  2  ○ SW-Piano-1 (Switch)
  3  ○ SW-Core (Switch)
  4  ○ R-Sede (Router)  — routed: 192.168.2.0/24 via 10.0.0.2 (port 2)
  5  ○ R-Filiale (Router)  — routed: 192.168.2.0/24 is on port 1
  6  ○ SW-Filiale (Switch)
  7  ● PC-Filiale-1 (PC)
Trace complete: destination reached.
pixelcake> ping PC-Filiale-1 from PC-Sede-1
Pinging PC-Filiale-1 (192.168.2.11) from PC-Sede-1...
Request timed out.
Ping failed (blocked): reply: R-Filiale has no route to 192.168.1.11
  dropped at: R-Filiale
```

R-Filiale dice a PC-Filiale-1, il mittente della risposta, che non ha una rotta. A PC-Sede-1 non torna nulla, e il suo ping resta senza risposta ([che cosa vede il mittente](#sender-sees)).

## Il tempo di un ping {#time}

`ping` stampa quanto è durato lo scambio: `time=0.44ms`. Il tempo non è misurato: si ricava dalle strade che il motore ha trovato, e non cambia mai la risposta. Una linea lenta è lenta, non rotta.

È la somma di tre parti:

1. **La richiesta, in un verso**: ogni cavo che percorre e ogni dispositivo che attraversa, dal mittente al dispositivo che risponde.
2. **La risposta, in un verso**, sulla sua strada, che può essere un'altra ([una risposta è un pacchetto a sé](#flows)).
3. **Le due estremità**, 0,1 ms ciascuna, una volta sola: il mittente, per mandare la richiesta e prendere la risposta, e il dispositivo che risponde. Un dispositivo che fa il ping a se stesso conta una volta.

Un cavo impiega il tempo del suo mezzo e della sua lunghezza, oppure il ritardo scritto a mano sulla sua connessione ([il tempo di un pacchetto](../building/cables.md#delay)). Un dispositivo impiega il tempo che gli serve per far passare il pacchetto; un simbolo Cloud, il tempo della rete che rappresenta:

| Attraversato | In un verso |
|---|---|
| Switch | 0,01 ms |
| Access point | 0,05 ms |
| Router | 0,1 ms |
| Firewall | 0,2 ms |
| Bilanciatore di carico | 0,1 ms |
| Simbolo Cloud chiamato Internet | 10 ms |
| Qualunque altro simbolo Cloud (la rete MPLS di un operatore, una linea privata) | 4 ms |

Così due PC sullo stesso switch rispondono in circa 0,2 ms, e un server dietro un router in meno di mezzo millisecondo:

```ncl sample=office
pixelcake> ping PC-2 from PC-1
Pinging PC-2 (192.168.10.12) from PC-1...
Reply from 192.168.10.12: hops=3 time=0.22ms
pixelcake> ping Web-01 from PC-1
Pinging Web-01 (192.168.20.10) from PC-1...
Reply from 192.168.20.10: hops=5 time=0.44ms
```

Tra le due sedi un ping prende la linea principale, 80 km di fibra. Quando la sua porta è spenta da un capo subentra la riserva, una linea DSL di ogni sede verso l'operatore, e lo stesso ping dura più di venti volte tanto:

```ncl sample=two-sites
pixelcake> ping PC-Filiale-1 from PC-Sede-1
Pinging PC-Filiale-1 (192.168.2.11) from PC-Sede-1...
Reply from 192.168.2.11: hops=7 time=1.5ms
pixelcake> interface 2 down on R-Sede
port 2 on R-Sede is now down
pixelcake> ping PC-Filiale-1 from PC-Sede-1
Pinging PC-Filiale-1 (192.168.2.11) from PC-Sede-1...
Reply from 192.168.2.11: hops=8 time=33ms
  note: reply: R-Filiale: the route 192.168.1.0/24 via 10.0.0.1 is unusable (port 2 on R-Sede is disabled), the route 192.168.1.0/24 via 10.0.2.1 is used instead
```

Un tempo si scrive con due decimali sotto 1 ms (`0.44ms`), con uno fino a 10 ms (`7.4ms`), e intero da lì in su (`40ms`): il terminale scrive in inglese, con il punto. Non varia nulla: ogni risposta di un ping sullo stesso disegno impiega lo stesso tempo.

## Quando un pacchetto viene scartato {#icmp-errors}

Un router vero che non riesce a far proseguire un pacchetto lo dice al mittente, con un messaggio di errore ICMP. Il motore fa lo stesso. Quando ferma un pacchetto, calcola se un router manda un errore, quale, e se l'errore torna fino al mittente.

### Chi manda quale errore {#who-sends}

L'errore lo manda un router o un firewall attraversato dal pacchetto, dall'indirizzo dell'interfaccia da cui il pacchetto è entrato. Gli errori sono tre:

| Errore | Quando il router |
|---|---|
| rete irraggiungibile | non ha una strada per far proseguire il pacchetto: nessuna rotta, una rotta il cui prossimo salto non sta in nessuna delle sue reti, oppure un'uscita da una porta spenta, senza cavo, o con la linea caduta (i cavi tagliati, il dispositivo all'altro capo spento, o la porta all'altro capo spenta) |
| host irraggiungibile | ha una strada, ma il pacchetto non riesce ad attraversare la rete dopo di lui: lì nessuno ha l'indirizzo, della destinazione o del prossimo salto; oppure, più avanti, una porta o un cavo è spento o tagliato, una VLAN non passa, o il dispositivo a cui va il pacchetto è spento |
| tempo scaduto | è quello dove il pacchetto esaurisce il suo tempo di vita girando in tondo fra i router. Un pacchetto parte con un tempo di vita di 64, ogni router o firewall che lo instrada ne toglie uno, e il router dove arriva a 0 manda l'errore |

Nessun altro ne manda. Non lo fanno uno switch né un access point, e nemmeno un router o un firewall senza indirizzi sulle porte, che lascia soltanto passare il traffico. Il mittente non manda errori a se stesso: un pacchetto che si ferma su di lui, o sulla sua rete prima di qualunque router, è un caso a parte ([che cosa vede il mittente](#sender-sees)). Non si manda mai un errore su un errore.

### La strada del ritorno {#error-way-back}

L'errore è un pacchetto a sé. Va dal router all'indirizzo da cui il router ha visto arrivare il pacchetto, e si segue come una risposta: con le tabelle di instradamento dei dispositivi che incontra, che possono rimandarlo per una strada diversa da quella da cui è venuto il pacchetto.

- Un firewall che ha lasciato passare il pacchetto lascia passare anche il suo errore. Un firewall che non ha visto il pacchetto giudica l'errore come un pacchetto nuovo, un ping per le sue regole, e può scartarlo.
- Un dispositivo NAT che ha tradotto il pacchetto traduce indietro l'errore, verso il mittente vero. Un errore che parte da un router dietro un [inoltro](../services/nat.md#forwards) esce dal dispositivo che inoltra con l'indirizzo pubblico a cui il mittente aveva mirato, come fanno i dispositivi NAT veri, e il mittente lo vede arrivare da lì.
- Un errore scartato sulla strada del ritorno è perso. Nessuno viene avvisato.

L'errore va al mittente del pacchetto scartato. Quando a fermarsi è la risposta di un ping, quel mittente è il dispositivo interrogato, e a chi ha fatto il ping non torna nulla, come nell'[esempio della risposta](#flows).

Nella rete «Sede» un inoltro può pubblicare Srv-Interno per il ping all'indirizzo pubblico di FW-Edge, con una regola che lo lascia entrare. Se su SW-Core la porta del server è spenta, Router-Core non riesce a far attraversare al ping la sua ultima rete, e manda host irraggiungibile da 10.0.0.1, la sua porta verso FW-Edge. FW-Edge dà all'errore l'indirizzo a cui PC-Remoto aveva mirato:

```ncl sample=site
pixelcake> add forward ping from interface 3 to Srv-Interno on FW-Edge
FW-Edge: forward 2 added — forward ping from interface 3 to 192.168.20.10
  Srv-Interno → 192.168.20.10
  from outside it is reached at 203.0.113.1
  a firewall also needs a rule that lets it in: add rule allow ping from untrust to 192.168.20.10 on FW-Edge
pixelcake> add rule allow ping from untrust to 192.168.20.10 on FW-Edge
FW-Edge: rule 2 added — allow ping from untrust to 192.168.20.10
pixelcake> interface 3 down on SW-Core
port 3 on SW-Core is now down
pixelcake> ping 203.0.113.1 from PC-Remoto
Pinging FW-Edge (203.0.113.1) from PC-Remoto...
Reply from 203.0.113.1: Destination host unreachable.
Ping failed (blocked): request: port 3 on SW-Core is disabled
  dropped at: SW-Core
  note: 203.0.113.1 is FW-Edge, which forwards ping to Srv-Interno (port forward 2)
  note: request: Internet is not simulated: traffic assumed to pass
  note: request: firewall FW-Edge: allowed by rule 2 (allow ping from untrust to 192.168.20.10)
```

### Che cosa vede il mittente {#sender-sees}

`ping` nel terminale stampa per prima la riga che stamperebbe un programma di ping sul mittente, poi il motivo:

| La prima riga | Che cosa è tornato al mittente |
|---|---|
| `Reply from <address>: Destination net unreachable.` | l'errore rete irraggiungibile |
| `Reply from <address>: Destination host unreachable.` | l'errore host irraggiungibile |
| `Reply from <address>: TTL expired in transit.` | l'errore tempo scaduto |
| `Request timed out.` | nulla: la richiesta è arrivata fino a un router, a un firewall o a un simbolo Internet o Cloud, ed è stata scartata lì o più avanti senza un errore, oppure il suo errore si è perso tornando, oppure è stata scartata la risposta |
| nessuna riga | la richiesta è stata scartata sulla rete del mittente, prima di qualunque router, firewall o simbolo Internet o Cloud: niente gateway, un gateway che nessuno ha, nessuno con quell'indirizzo su quella rete, un gateway che rifiuta la trama sulla sua stessa porta, o uno switch di quella rete che la ferma (una porta spenta, una VLAN, una tempesta). Un computer vero se ne accorge da solo, e il motivo dice quale dei casi è |

L'indirizzo è quello da cui il mittente vede arrivare l'errore: l'interfaccia da cui il pacchetto è entrato nel router, a meno che un dispositivo NAT sulla strada del ritorno l'abbia tradotto.

```ncl sample=office
pixelcake> interface 1 down on SW-Servers
port 1 on SW-Servers is now down
pixelcake> ping Web-01 from PC-1
Pinging Web-01 (192.168.20.10) from PC-1...
Reply from 192.168.10.1: Destination host unreachable.
Ping failed (blocked): request: port 1 on SW-Servers is disabled
  dropped at: SW-Servers
pixelcake> interface 1 up on SW-Servers
port 1 on SW-Servers is now up
pixelcake> interface 2 down on Router-1
port 2 on Router-1 is now down
pixelcake> ping Web-01 from PC-1
Pinging Web-01 (192.168.20.10) from PC-1...
Reply from 192.168.10.1: Destination net unreachable.
Ping failed (blocked): request: port 2 on Router-1 is disabled
  dropped at: Router-1
```

Router-1 risponde tutte e due le volte da 192.168.10.1, la sua porta 1, da cui è entrato il ping. La prima volta aveva una strada verso 192.168.20.0/24, ma la porta di Web-01 su SW-Servers era spenta: host irraggiungibile, e il pacchetto si è fermato su SW-Servers. La seconda volta era spenta la sua porta 2, e quella rete era uscita dalla sua tabella: rete irraggiungibile.

Quando il pacchetto gira in tondo, l'errore arriva dal router dove si esaurisce il tempo di vita. Qui una rotta per metà della rete della filiale è più specifica della rete a cui R-Filiale è collegato, quindi R-Filiale rimanda il pacchetto a R-Sede, che lo manda di nuovo a R-Filiale:

```ncl sample=two-sites
pixelcake> add route 192.168.2.0/25 via 10.0.0.1 on R-Filiale
R-Filiale: route to 192.168.2.0/25 via 10.0.0.1 added
pixelcake> ping PC-Filiale-1 from PC-Sede-1
Pinging PC-Filiale-1 (192.168.2.11) from PC-Sede-1...
Reply from 10.0.0.2: TTL expired in transit.
Ping failed (blocked): request: routing loop: the packet comes back to R-Sede
  dropped at: R-Sede
```

Il motore ferma il pacchetto la prima volta che torna indietro, su R-Sede, e quello è il motivo. Il tempo di vita invece si esaurisce al sessantaquattresimo router a cui il pacchetto viene consegnato: R-Filiale, che risponde da 10.0.0.2, la sua porta sulla linea principale.

### Scarti che nessuno segnala {#silent-drops}

Tre tipi di scarto non vengono segnalati a nessuno, come nelle reti vere:

- una regola del firewall, la politica delle zone o la lista di accesso di un router: una regola scarta in silenzio, come fa la maggior parte dei firewall se non gli si dice altrimenti ([il firewall](#firewall));
- il simbolo Internet che rifiuta un indirizzo privato: rappresenta dei router che non sono disegnati, e che non rispondono ([la traduzione degli indirizzi](#nat));
- una [tempesta di broadcast](../building/spanning-tree.md#storm).

Se il pacchetto è arrivato fino a un router, a un firewall o a un simbolo Internet o Cloud, il mittente vede `Request timed out.`. Una tempesta sugli switch del mittente ferma il pacchetto prima di tutti loro: allora il ping non ha questa riga, solo il motivo ([che cosa vede il mittente](#sender-sees)).

Anche il canvas mostra l'errore. Dopo che il pacchetto si è fermato, l'errore parte dal router che lo manda e torna al mittente, in rosso; quando nessuno lo manda, non torna nulla ([il pannello della simulazione](simulation-panel.md#answer), [la presentazione](presentation.md#ask)). Un errore si manda per qualunque pacchetto, una pagina o un'email come un ping, e il canvas lo mostra per tutti. Nel terminale lo stampano solo `ping` e `traceroute`.

## Traceroute {#traceroute}

`trace` e `traceroute` rispondono a due domande diverse. `trace` segue un pacchetto e dice che cosa gli ha fatto ogni dispositivo, switch compresi: è il motore che spiega la sua risposta. `traceroute`, o `tracert`, mostra quello che un computer della rete può scoprire da solo. Manda dei ping con un tempo di vita di 1, poi di 2, poi di 3, e così via. Per ciascuno, il router dove il tempo di vita si esaurisce risponde tempo scaduto, dall'interfaccia da cui è entrata la sonda, e la riga dà il suo nome, quell'indirizzo e il tempo di andata e ritorno.

```ncl sample=two-sites
pixelcake> traceroute PC-Filiale-1 from PC-Sede-1
Traceroute to PC-Filiale-1 (192.168.2.11) from PC-Sede-1, 30 hops max:
  1  R-Sede (192.168.1.1)  0.14 ms
  2  R-Filiale (10.0.0.2)  1.1 ms
  3  PC-Filiale-1 (192.168.2.11)  1.5 ms
Traceroute complete: destination reached.
```

Sono elencati solo i dispositivi che tolgono uno al tempo di vita: i router e i firewall con indirizzi sulle porte. Uno switch o un access point no, e nemmeno un router senza indirizzi. Un simbolo Internet o Cloud attraversato dalle sonde è una riga, senza indirizzo e senza tempo: rappresenta i router dei provider, che non sono disegnati. Il tempo della riga di un router è la strada della sonda fino a lui, la strada della sua risposta all'indietro e gli 0,1 ms del mittente ([il tempo di un ping](#time)); la riga della destinazione ha il tempo di un ping. Dietro un dispositivo NAT, l'indirizzo è quello da cui il mittente vede arrivare la risposta ([la strada del ritorno](#error-way-back)).

L'elenco finisce:

- alla destinazione, quando risponde e la sua risposta torna: `Traceroute complete: destination reached.`;
- su un router che risponde rete irraggiungibile o host irraggiungibile invece di tempo scaduto: la sua riga finisce con `!N` o `!H`;
- dove la sonda viene scartata e nessuno lo dice, o dove la risposta della destinazione non torna: una riga `* * *`, poi il motivo. Un traceroute vero continua a stampare `* * *` fino al salto 30;
- quando il pacchetto gira in tondo, appena ogni router del giro ha risposto due volte;
- al salto 30.

Anche un router la cui risposta si perde tornando è una riga `* * *`: dopo un tempo scaduto l'elenco continua, dopo un irraggiungibile si ferma. Un pacchetto scartato prima di qualunque router non dà nessuna riga, solo il motivo, come un ping non stampa per lui nessuna prima riga.

```ncl continue
pixelcake> add route 192.168.2.0/25 via 10.0.0.1 on R-Filiale
R-Filiale: route to 192.168.2.0/25 via 10.0.0.1 added
pixelcake> traceroute PC-Filiale-1 from PC-Sede-1
Traceroute to PC-Filiale-1 (192.168.2.11) from PC-Sede-1, 30 hops max:
  1  R-Sede (192.168.1.1)  0.14 ms
  2  R-Filiale (10.0.0.2)  1.1 ms
  3  R-Sede (10.0.0.1)  1.1 ms
  4  R-Filiale (10.0.0.2)  2.1 ms
  the packet goes round a loop: the same routers answer again and again
Traceroute stopped: routing loop: the packet comes back to R-Sede
```

Nella rete «Sede», l'uscita verso Internet e un firewall che scarta in silenzio:

```ncl sample=site
pixelcake> traceroute PC-Remoto from PC-Uffici-1
Traceroute to PC-Remoto (203.0.113.50) from PC-Uffici-1, 30 hops max:
  1  Router-Core (192.168.10.1)  0.12 ms
  2  FW-Edge (10.0.0.2)  0.32 ms
  3  Internet  (routers of the providers, not drawn)
  4  PC-Remoto (203.0.113.50)  40 ms
  note: request: firewall FW-Edge: no rule matches, zone policy trust → untrust allowed
  note: request: Internet is not simulated: traffic assumed to pass
  note: reply: Internet is not simulated: traffic assumed to pass
  note: reply: firewall FW-Edge: no rule matches, zone policy untrust → trust allowed (reply to an allowed flow)
Traceroute complete: destination reached.
pixelcake> traceroute Srv-Interno from Web-Pubblico
Traceroute to Srv-Interno (192.168.20.10) from Web-Pubblico, 30 hops max:
  1  * * *
    no answer from here on: firewall FW-Edge: no rule matches, zone policy dmz → trust denied
    (a real traceroute keeps printing * * * up to hop 30)
Traceroute stopped: firewall FW-Edge: no rule matches, zone policy dmz → trust denied
```

FW-Edge è il primo router sulla strada da Web-Pubblico, e la sua politica delle zone scarta la sonda prima che se ne guardi il tempo di vita: la prima riga resta senza risposta.

## I guasti simulati {#failures}

In [presentazione](presentation.md#failures) un dispositivo può essere dato per spento e un cavo per tagliato. Il disegno non cambia: il motore riceve l'elenco dei guasti insieme al disegno, e attraverso quei dispositivi e quei cavi non fa passare nulla.

- Un dispositivo spento non manda nulla e non prende nulla. Un cavo tagliato non porta nulla. I motivi sono `SW-Core is down` e `link R-HQ–R-Branch is down`.
- La consegna li aggira quando il disegno offre un'altra strada, e un router ritira una rotta che non ha più nessun cavo che funzioni (vedi [le rotte di riserva](#backup-route)).
- Un'assegnazione DHCP non cambia: un dispositivo tiene l'indirizzo che aveva, anche quando è spento il suo server DHCP.
- Una ricerca di nome è una domanda come le altre. Con il server DNS spento, o la strada verso di lui tagliata, un nome non trova nessun indirizzo mentre gli indirizzi rispondono ancora.

Il terminale interroga lo stesso motore con gli stessi guasti per tutto il tempo che dura la presentazione.

## I motivi e le note {#reasons}

Una risposta è uno di quattro verdetti:

| Verdetto | Significato |
|---|---|
| `success` | la destinazione ha risposto (e, per un flusso, ogni tratto è arrivato) |
| `blocked` | il pacchetto è stato scartato per strada: il motivo dice perché, e dove |
| `unreachable` | nessuna catena di cavi unisce i due dispositivi |
| `error` | la domanda non si può provare: un'estremità non esiste, non ha un indirizzo utilizzabile o ha un indirizzo in conflitto, le due estremità di una pagina, di un download o di un'email sono lo stesso dispositivo, oppure non c'è un server di posta o un'uscita verso Internet da cui far passare un'email. (Un dispositivo che fa il ping a se stesso risponde, senza che il pacchetto esca, come fa un `trace` verso se stesso.) |

Quando il pacchetto si ferma, la risposta dice due cose: il **motivo**, in una frase che nomina il dispositivo, la porta, la rotta o la regola; e il **dispositivo dove si è fermato**, `dropped at:` nel terminale, la cornice rossa nel pannello e nella presentazione. È il dispositivo che ha in mano il pacchetto quando si ferma. Per una porta, una regola o una rotta è il dispositivo a cui appartengono; per un cavo tagliato o un dispositivo spento è il dispositivo davanti, l'ultimo che poteva ancora mandare. In un flusso il motivo comincia con il nome del tratto che è fallito.

```ncl sample=office
pixelcake> interface 1 down on SW-Office
port 1 on SW-Office is now down
pixelcake> ping PC-2 from PC-1
Pinging PC-2 (192.168.10.12) from PC-1...
Ping failed (blocked): request: port 1 on SW-Office is disabled
  dropped at: SW-Office
pixelcake> interface 1 up on SW-Office
port 1 on SW-Office is now up
pixelcake> set gateway of PC-1 to 192.168.10.99
PC-1: gateway set to 192.168.10.99
pixelcake> ping Web-01 from PC-1
Pinging Web-01 (192.168.20.10) from PC-1...
Ping failed (blocked): request: PC-1 uses gateway 192.168.10.99, but Router-1 port 1 on its network is 192.168.10.1
  dropped at: PC-1
```

Nessuno dei due ping stampa una prima riga per il mittente: tutti e due i pacchetti si sono fermati sulla rete di PC-1, prima di qualunque router ([che cosa vede il mittente](#sender-sees)).

I motivi sono scritti in inglese, in entrambe le lingue dell'interfaccia, e nominano i dispositivi come li nomina il disegno. Questi sono i più frequenti:

| Il motivo dice | Vuol dire |
|---|---|
| `no default gateway configured on PC-1` | un dispositivo deve uscire dalla sua rete e non ha un gateway |
| `Router-1 has no route to 192.168.30.11` | un router non ha nessuna voce per la destinazione |
| `PC-1 uses gateway …, but Router-1 port 1 on its network is …` | il gateway non è l'indirizzo di nessuna porta di router su quella rete |
| `port 2 on SW-Office is disabled` | la porta è spenta |
| `VLAN 10 does not leave through port 2 on SW-Office: …` | la VLAN del pacchetto non può uscire da quella porta |
| `R-1 has no sub-interface for VLAN 20 on port 1` | una trama con l'etichetta di una VLAN è arrivata a una porta di router che per quella VLAN non ha una sottointerfaccia |
| `firewall FW-Edge: denied by rule 2 (…)` | una regola dice di negare, con il suo numero |
| `firewall FW-Edge: no rule matches, zone policy dmz → trust denied` | nessuna regola decide, e decidono le zone |
| `router Router-Core: no rule allows it` | un router ha delle regole, e nessuna permette il pacchetto |
| `firewall FW-Edge: no rule allows it, and the zone policy cannot decide: …` | un firewall ha delle regole, nessuna permette il pacchetto, e la zona di un lato non è nota: la fine dice quale |
| `address conflict: 192.168.20.10 is on both Web-01 and Mail-01, …` | due dispositivi hanno l'indirizzo a cui va la domanda, o da cui parte |
| `Internet does not carry private addresses: …` | un indirizzo privato è arrivato al simbolo Internet, o doveva uscirne |
| `VLAN 20 does not get through: port 7 on SW-2, …, is blocked by spanning tree` | l'unico cavo che porta la VLAN è quello che lo spanning tree blocca |
| `loop without spanning tree: broadcast storm in VLAN 10 on SW-1, SW-2, SW-3` | lo spanning tree è spento su tutti gli switch di un anello |
| `SW-Core is down`, `link R-HQ–R-Branch is down` | un guasto simulato |
| `PC-2 is an end device: it does not forward traffic for others` | l'unica strada passa da un dispositivo finale |
| `Laptop-1 has no address: no DHCP server answers on its network` | una scheda in DHCP non ha ricevuto un indirizzo |
| `routing loop: the packet comes back to Router-1` | due router se lo rimandano |

Ciò che il motore non può verificare **non passa mai in silenzio come un successo**: aggiunge una nota alla risposta. Una nota non è un errore. Quelle più frequenti:

- `Router-1 has no interface addresses: gateway and routing not verified`: le porte del router non hanno indirizzo, quindi si assume che faccia passare il pacchetto.
- `Internet is not simulated: traffic assumed to pass`: il simbolo Internet è un segnaposto. `203.0.113.1 is not in the drawing: Internet assumed to take the traffic` dice che un gateway appartiene al mondo esterno.
- `link A–B has no port binding…: per-port rules skipped`: un'estremità di un cavo non è assegnata a nessuna porta o scheda.
- `port 7 on SW-Piano-2 was blocked by spanning tree and is now open: …`: un guasto simulato ha aperto una porta che il pacchetto attraversa, e una rete vera ci mette il suo tempo.
- `firewall FW-1 has no zone binding: allowed` (un firewall senza regole attive), oppure una regola che `names a zone and the link is not attached to a port: skipped`, o che `names a zone and port 4 is in no zone: skipped`.
- `firewall FW-1: allowed by rule 1 (…)`, `router R-1: denied by rule 1 (…)`, `NAT: source … → …`, e la riga su una rotta che non si può usare e su quella usata al suo posto, che dicono che cosa ha fatto il dispositivo e sono lì per essere lette.

Il terminale stampa le note sotto la risposta. Il pannello della simulazione mostra solo il motivo per cui il pacchetto si è fermato; la [presentazione](presentation.md#ask) mostra il percorso salto per salto con le note di ogni salto, e `trace` le stampa nel terminale.

## Che cosa non è simulato {#not-simulated}

> [!LIMITS]
> - **Non è un simulatore di pacchetti.** Non ci sono ARP, tabelle MAC, instradamento dinamico (RIP, OSPF, BGP) né ridondanza del gateway: un host ha un gateway per ogni scheda di rete. Le rotte sono quelle scritte. Un computer che sulla sua rete non trova nessuno a cui mandare lo sa solo dal motivo; uno vero si direbbe da solo host irraggiungibile, quando la sua richiesta ARP resta senza risposta.
> - **Si guarda solo la linea.** Una rotta viene ritirata quando la porta da cui esce è spenta, o quando la sua linea non porta nulla: i cavi sono tagliati, i dispositivi all'altro capo sono spenti, o lì le interfacce sono spente. Un prossimo salto che si spegne dietro uno switch non si vede, come con una rotta statica su un apparato vero, e il pacchetto si perde lì.
> - **Tre errori ICMP.** Rete irraggiungibile, host irraggiungibile e tempo scaduto, mandati solo da router e firewall. Non ci sono i redirect, né "fragmentation needed" (un pacchetto non ha una dimensione e un collegamento non ha un MTU), né "administratively prohibited": una regola scarta sempre in silenzio, e non si può impostare perché rifiuti con una risposta. Una regola non può nominare a parte i messaggi di errore: per un firewall un errore è un ping. I router mandano errori senza limiti di frequenza, e ogni pacchetto parte con un tempo di vita di 64.
> - **Traceroute manda dei ping.** Una sonda per salto, non tre, e niente sonde UDP o TCP. Dopo uno scarto che nessuno segnala stampa `* * *` una volta e si ferma, mentre uno vero continua fino al salto 30. Una sonda scartata da una regola non riceve risposta, nemmeno dal dispositivo dove si esaurisce il suo tempo di vita; gli apparati veri qui non si comportano tutti allo stesso modo.
> - **Il tempo è calcolato, non misurato.** Il tempo che stampano `ping` e `traceroute` è una somma di valori tipici: il mezzo e la lunghezza di ogni cavo, ogni dispositivo attraversato, le due estremità ([il tempo di un ping](#time)). Non ci sono la banda (la "Banda" è un'etichetta) né il collo di bottiglia, code o congestione, variazioni del ritardo o perdita di pacchetti: una linea lenta non è mai una linea rotta, e `Request timed out.` vuol dire che non è tornato nulla, mai che è tornato tardi.
> - **Quattro servizi.** Un flusso è ping, web, email o DNS (un download è web per un firewall). Non ci sono porte TCP o UDP, e il traffico indirizzato al firewall stesso non viene filtrato.
> - **Il NAT è per servizio, non per numero di porta.** Due flussi non si contendono mai una traduzione. Un server raggiunto da dentro al suo indirizzo pubblicato non è trattato a parte, e un dispositivo dietro due livelli di NAT si trova per nome solo attraverso il primo.
> - **Un'assegnazione DHCP è calcolata, non negoziata.** Niente durata dell'assegnazione, rinnovo o prenotazione, niente relay attraverso un router, e una porta di router non può prendere il proprio indirizzo dal DHCP.
> - **Il DNS è un solo server, interrogato ogni volta.** Niente secondo server, niente inoltro tra server, niente cache, niente ricerca inversa, niente alias o nomi jolly. I nomi sono per il terminale.
> - **Le sottointerfacce hanno il numero della loro VLAN, su router e firewall.** `1.10` è la VLAN 10 sulla porta 1, e una trama senza etichetta appartiene all'indirizzo della porta stessa: una porta di router non ha una VLAN nativa, e una sottointerfaccia non può avere un numero suo. Uno switch non instrada tra le sue VLAN (non c'è lo switch di livello 3), e una trama porta al massimo un'etichetta VLAN.
> - **Internet è un segnaposto.** Il simbolo chiamato Internet trasporta indirizzi pubblici e rifiuta quelli privati; dietro di lui non si simula nulla. Un bilanciatore di carico lascia passare il traffico senza bilanciarlo.
>
> Gli stessi limiti, in un posto solo, sono in [che cosa non è simulato](../reference/limits-and-faq.md#not-simulated).
