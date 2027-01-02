# Javno iskanje mojstrov: ena bralna storitev za vse kanale

Stanje: 2. 1. 2027. **Načrt, čaka na odobritev. Nič ni vklopljeno.** Ne čaka na RAG in ne potrebuje AI.

## Kaj že obstaja

| Del | Koda | Uporaba |
|---|---|---|
| Razvrščanje preverjenih mojstrov | `findCraftsmen` v `lib/agents/matching/smartMatchingAgent.ts` | Concierge, orodje `find_matching_obrtniki`, zunanji izvajalci |
| Podjetja iz AJPES | `findExternalProviders` v `lib/external-providers/find.ts` | `/api/v1/external-providers`, privzeto izklopljeno |
| Kraji in razdalje | `lib/geo/slovenia.ts` | brez zunanjega klica |

Manjka skupna oblika odgovora. Vsak kanal danes sam izbere polja, zato lahko eden razkrije več kot drugi.

## Predlog

En modul, `lib/craftsmen/public-search.ts`, nad obstoječima funkcijama. Brez nove baze, tabele ali orkestratorja.

```ts
searchPublicCraftsmen({ category: string, city: string, limit?: number }): Promise<{
  partners: PublicCraftsman[]   // preverjeni partnerji LiftGO
  external: ExternalProvider[]  // ločeno, nikoli v istem seznamu
  notice: string | null         // npr. neznan kraj
}>
```

- **`PublicCraftsman`** ima samo: ID, ime podjetja, povezavo na javni profil, povprečno oceno ali »nov, še brez ocen«, razdaljo v km, `paidPlacement` in razloge za uvrstitev.
- **Nikoli:** telefon, e-pošta, naslov, koordinate, paket, notranje točke, podatki o povpraševanjih.
- **Kategorija** se sprejme po imenu, oznaki ali ID-ju prek obstoječega `resolveCategory`.
- **Neznan kraj** ne sproži plačljivega geokodiranja; odgovor to pove. Isti izklop je za `agent.match` že v #884.
- **Zunanji izvajalci** imajo vedno `verified: false`, vir, datum preverjanja in napis »Ni partner LiftGO. Podatki: AJPES.« Besedilo pripravi storitev, da ga kanal ne more izpustiti.

## Javno in zasebno

| Javno: ta storitev | Zasebno: ostane ločeno |
|---|---|
| kdo dela kaj in kje, ocena, povezava | oddaja povpraševanja, ponudbe, sporočila, plačila |
| brez prijave, samo branje | prijava in lastništvo na `povprasevanja` |
| predpomnjenje 5 minut | nikoli v predpomnilniku |

Zunanji kanal nikoli ne odda povpraševanja sam. Vrne povezavo na `/novo-povprasevanje` s predizpolnjeno kategorijo in krajem; odda ga človek.

## Kanali

| Kanal | Priklop | Dostop | Zastavica (privzeto `false`) |
|---|---|---|---|
| Splet | obstoječe strani kličejo storitev | javno, `searchLimiter` | ni potrebna; enak izpis |
| Concierge in orodje `craftsmen.search` | zamenja neposreden klic `findCraftsmen` | kot danes, v kvoti AI | ni potrebna |
| Zunanji API | `GET /api/v1/craftsmen` | javno, 30 zahtev na minuto na IP, zapis v `docs/openapi.json` | `PUBLIC_CRAFTSMEN_API_ENABLED` |
| MCP (ChatGPT, Claude, Gemini) | `/api/mcp` z enim bralnim orodjem `search_craftsmen` | kot API; opis orodja navaja, da so podatki zunanjih izvajalcev iz AJPES | `PUBLIC_CRAFTSMEN_MCP_ENABLED` |
| Glas (Siri, Google) | isti API; do 3 zadetki in kratek stavek | kot API | ista kot API |

API in MCP ne kličeta LLM, zato ne porabljata kvote in ne povzročata stroška ponudnika. Povpraševanje v naravnem jeziku razume odjemalec, ne LiftGO.

## Koraki

1. **Storitev in testi**, spletni kanal in Concierge prek nje. Izpis ostane enak. En PR, po #884.
2. **API** za zastavico, z OpenAPI.
3. **MCP** nad istim modulom.
4. **Glas** po podatkih o rabi API-ja.

## Sprejemna merila

- Test pregleda odgovor vsakega kanala in pade ob vsakem polju zunaj seznama.
- Partner in zunanji izvajalec nista nikoli v istem seznamu; zunanji ima vedno vir in napis.
- Plačana prednost je označena v vseh kanalih.
- Ponovljeno iskanje ne zapiše leada, obvestila ali povpraševanja.
- Skriti, nepreverjeni in nedosegljivi mojstri se ne pojavijo.
- Ob izpadu baze odgovor 503, ne prazen seznam, ki bi pomenil »ni mojstrov«.

## Tveganja in vračanje

Množično pobiranje podatkov: omejitev na IP in največ 10 zadetkov. Podatki AJPES o samostojnih podjetnikih so lahko osebni, zato ostane `suppressed_at` in postopek izbrisa iz `docs/EXTERNAL_PROVIDERS.md`. Umik: zastavica na `false`; splet in Concierge od nje nista odvisna.

## Odločitve lastnika

1. Ali je seznam partnerjev dovoljeno deliti z zunanjimi pomočniki; potrditi je treba tudi pogoje za mojstre.
2. Ali so zunanji izvajalci AJPES dovoljeni zunaj spletne strani LiftGO.
