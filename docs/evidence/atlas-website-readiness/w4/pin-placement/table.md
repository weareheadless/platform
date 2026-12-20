# Listing pin placement — proof table

World package: `front/public/_front/atlas-world-v4/18dc66ff3e45`
Coordinate frame: origin `[-87.458228, 20.193837]`, m/deg `{ m_lon: 104518.385, m_lat: 110706.706 }`, axes `x east / y up / z south`
Region: x ∈ [-4800, 6400], z ∈ [-6400, 6400]

`source lat/lng` is the listing's own published coordinate. `rendered lat/lng` is what the shipped
package's `worldAnchorFromLngLat` produces for it, converted back to lat/lng under the frame's own
axes (z south). `error` is the distance, in metres, between the rendered point and the source
coordinate. No listing in the seed carries a precision field,
so every placed listing reads `unknown (no field in seed)` — the UI shows the approximate-area
label for exactly that reason. `in sea` triangulates the package's own `sea.json`; `in region`
tests the drawn anchor against `sectors.json` region.

| Listing | source lat | source lng | precision | rendered lat | rendered lng | error (m) | in sea | in region |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 404-tulum | 20.2119000 | -87.4631000 | unknown (no field in seed) | 20.2119000 | -87.4631000 | 0.0 | no | yes |
| aak-g01 | 20.1896089 | -87.4746255 | unknown (no field in seed) | 20.1896089 | -87.4746255 | 0.0 | no | yes |
| adhonai | 20.1921802 | -87.4773690 | unknown (no field in seed) | 20.1921802 | -87.4773690 | 0.0 | no | yes |
| afrodita | 20.1807762 | -87.4609820 | unknown (no field in seed) | 20.1807762 | -87.4609820 | 0.0 | no | yes |
| akasha | — | — | — | — | — | — | — | — |
| akua | 20.1973631 | -87.4648565 | unknown (no field in seed) | 20.1973631 | -87.4648565 | 0.0 | no | yes |
| akua-reserve | 20.1959396 | -87.4634865 | unknown (no field in seed) | 20.1959396 | -87.4634865 | 0.0 | no | yes |
| aldea-om | 20.2064144 | -87.4716532 | unknown (no field in seed) | 20.2064144 | -87.4716532 | 0.0 | no | yes |
| amari-tulum | 20.2177727 | -87.4876819 | unknown (no field in seed) | 20.2177727 | -87.4876819 | 0.0 | no | yes |
| amira-district | 20.1861394 | -87.4469639 | unknown (no field in seed) | 20.1861394 | -87.4469639 | 0.0 | no | yes |
| amour-by-giada | 20.2003202 | -87.4633098 | unknown (no field in seed) | 20.2003202 | -87.4633098 | 0.0 | no | yes |
| angelique | 20.1888098 | -87.4648342 | unknown (no field in seed) | 20.1888098 | -87.4648342 | 0.0 | no | yes |
| ardeh | 20.2010537 | -87.4634688 | unknown (no field in seed) | 20.2010537 | -87.4634688 | 0.0 | no | yes |
| aruna | 20.1991671 | -87.4724077 | unknown (no field in seed) | 20.1991671 | -87.4724077 | 0.0 | no | yes |
| athara | 20.1961724 | -87.4713133 | unknown (no field in seed) | 20.1961724 | -87.4713133 | 0.0 | no | yes |
| atia | 20.1978430 | -87.4687399 | unknown (no field in seed) | 20.1978430 | -87.4687399 | 0.0 | no | yes |
| atia-essence | 20.1943056 | -87.4698611 | unknown (no field in seed) | 20.1943056 | -87.4698611 | 0.0 | no | yes |
| attha-holistika | 20.1993322 | -87.4813780 | unknown (no field in seed) | 20.1993322 | -87.4813780 | 0.0 | no | yes |
| aurea | 20.1977261 | -87.4717283 | unknown (no field in seed) | 20.1977261 | -87.4717283 | 0.0 | no | yes |
| babel | 20.2094370 | -87.4798558 | unknown (no field in seed) | 20.2094370 | -87.4798558 | 0.0 | no | yes |
| bacab | 20.2051222 | -87.4748458 | unknown (no field in seed) | 20.2051222 | -87.4748458 | 0.0 | no | yes |
| baktun | 20.2024504 | -87.4598217 | unknown (no field in seed) | 20.2024504 | -87.4598217 | 0.0 | no | yes |
| beh-keech | 20.1885681 | -87.4697373 | unknown (no field in seed) | 20.1885681 | -87.4697373 | 0.0 | no | yes |
| bodhi | 20.1882961 | -87.4736212 | unknown (no field in seed) | 20.1882961 | -87.4736212 | 0.0 | no | yes |
| boni-gardens | 20.2004677 | -87.4777010 | unknown (no field in seed) | 20.2004677 | -87.4777010 | 0.0 | no | yes |
| brahma | 20.1971645 | -87.4554285 | unknown (no field in seed) | 20.1971645 | -87.4554285 | 0.0 | no | yes |
| buongiorno | 20.1996170 | -87.4597241 | unknown (no field in seed) | 20.1996170 | -87.4597241 | 0.0 | no | yes |
| calakmul | 20.1939375 | -87.4599375 | unknown (no field in seed) | 20.1939375 | -87.4599375 | 0.0 | no | yes |
| canopia-villa | 20.1746410 | -87.4605213 | unknown (no field in seed) | 20.1746410 | -87.4605213 | 0.0 | no | yes |
| cardinal-tulum | 20.1941822 | -87.4611642 | unknown (no field in seed) | 20.1941822 | -87.4611642 | 0.0 | no | yes |
| casa-chichil | 20.1983293 | -87.4585252 | unknown (no field in seed) | 20.1983293 | -87.4585252 | 0.0 | no | yes |
| casa-kaa | 20.2222838 | -87.4752476 | unknown (no field in seed) | 20.2222838 | -87.4752476 | 0.0 | no | yes |
| casa-libre-airena | 20.2036124 | -87.4575334 | unknown (no field in seed) | 20.2036124 | -87.4575334 | 0.0 | no | yes |
| casa-makram | 20.1942038 | -87.4700442 | unknown (no field in seed) | 20.1942038 | -87.4700442 | 0.0 | no | yes |
| casalba-alana | 20.2198046 | -87.4693233 | unknown (no field in seed) | 20.2198046 | -87.4693233 | 0.0 | no | yes |
| casalba-alba | 20.2181003 | -87.4788908 | unknown (no field in seed) | 20.2181003 | -87.4788908 | 0.0 | no | yes |
| casalba-veleta | 20.1957772 | -87.4744545 | unknown (no field in seed) | 20.1957772 | -87.4744545 | 0.0 | no | yes |
| chaanha-2 | — | — | — | — | — | — | — | — |
| cheen-luum | 20.2030476 | -87.4536225 | unknown (no field in seed) | 20.2030476 | -87.4536225 | 0.0 | no | yes |
| cocay-oox | 20.1799241 | -87.4736863 | unknown (no field in seed) | 20.1799241 | -87.4736863 | 0.0 | no | yes |
| cocay-pi | 20.1805856 | -87.4729099 | unknown (no field in seed) | 20.1805856 | -87.4729099 | 0.0 | no | yes |
| condos-8 | 20.2024802 | -87.4718039 | unknown (no field in seed) | 20.2024802 | -87.4718039 | 0.0 | no | yes |
| cosmos-by-amari | 20.1988744 | -87.4810353 | unknown (no field in seed) | 20.1988744 | -87.4810353 | 0.0 | no | yes |
| cotulum | 20.2089730 | -87.4875718 | unknown (no field in seed) | 20.2089730 | -87.4875718 | 0.0 | no | yes |
| dejavu | 20.1999609 | -87.4539724 | unknown (no field in seed) | 20.1999609 | -87.4539724 | 0.0 | no | yes |
| distrito-arte | 20.2039840 | -87.4603495 | unknown (no field in seed) | 20.2039840 | -87.4603495 | 0.0 | no | yes |
| ekabtulum | 20.2176491 | -87.4416463 | unknown (no field in seed) | 20.2176491 | -87.4416463 | 0.0 | no | yes |
| endemico-kukulcan | 20.1763298 | -87.4557398 | unknown (no field in seed) | 20.1763298 | -87.4557398 | 0.0 | no | yes |
| ensamble | 20.1781390 | -87.4627220 | unknown (no field in seed) | 20.1781390 | -87.4627220 | 0.0 | no | yes |
| erena | 20.2022686 | -87.4759445 | unknown (no field in seed) | 20.2022686 | -87.4759445 | 0.0 | no | yes |
| essence | 20.1911535 | -87.4650947 | unknown (no field in seed) | 20.1911535 | -87.4650947 | 0.0 | no | yes |
| fruits | 20.1965606 | -87.4564270 | unknown (no field in seed) | 20.1965606 | -87.4564270 | 0.0 | no | yes |
| gardens-coba | 20.2208532 | -87.4554771 | unknown (no field in seed) | 20.2208532 | -87.4554771 | 0.0 | no | yes |
| gautama | 20.1962709 | -87.4774119 | unknown (no field in seed) | 20.1962709 | -87.4774119 | 0.0 | no | yes |
| grand-aston-alquimia | 20.2092445 | -87.4517482 | unknown (no field in seed) | 20.2092445 | -87.4517482 | 0.0 | no | yes |
| hermitage-keej-tulum | 20.1990748 | -87.4582046 | unknown (no field in seed) | 20.1990748 | -87.4582046 | 0.0 | no | yes |
| hideaways | 20.1748175 | -87.4578362 | unknown (no field in seed) | 20.1748175 | -87.4578362 | 0.0 | no | yes |
| hoja-santa | 20.1872537 | -87.4729038 | unknown (no field in seed) | 20.1872537 | -87.4729038 | 0.0 | no | yes |
| hunab-ku-sanctuary | 20.1753306 | -87.4634859 | unknown (no field in seed) | 20.1753306 | -87.4634859 | 0.0 | no | yes |
| hygge | 20.1985602 | -87.4770598 | unknown (no field in seed) | 20.1985602 | -87.4770598 | 0.0 | no | yes |
| icht | 20.2147304 | -87.4395568 | unknown (no field in seed) | 20.2147304 | -87.4395568 | 0.0 | no | yes |
| iik-tulum | 20.2119385 | -87.4535727 | unknown (no field in seed) | 20.2119385 | -87.4535727 | 0.0 | no | yes |
| itza-2 | 20.2017811 | -87.4656240 | unknown (no field in seed) | 20.2017811 | -87.4656240 | 0.0 | no | yes |
| itza-selva | 20.1989981 | -87.4643129 | unknown (no field in seed) | 20.1989981 | -87.4643129 | 0.0 | no | yes |
| itza-selva-2 | 20.1989981 | -87.4643129 | unknown (no field in seed) | 20.1989981 | -87.4643129 | 0.0 | no | yes |
| jade | 20.1855573 | -87.4638793 | unknown (no field in seed) | 20.1855573 | -87.4638793 | 0.0 | no | yes |
| jungle-paradise | 20.1819544 | -87.4635786 | unknown (no field in seed) | 20.1819544 | -87.4635786 | 0.0 | no | yes |
| kaatal-oox | 20.2089232 | -87.4772731 | unknown (no field in seed) | 20.2089232 | -87.4772731 | 0.0 | no | yes |
| kaax | 20.2008879 | -87.4522747 | unknown (no field in seed) | 20.2008879 | -87.4522747 | 0.0 | no | yes |
| kachava-jungla | 20.2648277 | -87.3922119 | unknown (no field in seed) | 20.2648277 | -87.3922119 | 0.0 | no | NO |
| kahya | 20.1838851 | -87.4719375 | unknown (no field in seed) | 20.1838851 | -87.4719375 | 0.0 | no | yes |
| kairos | 20.1378600 | -87.4629045 | unknown (no field in seed) | 20.1378600 | -87.4629045 | 0.0 | no | yes |
| kan-otoch | 20.1954727 | -87.4780201 | unknown (no field in seed) | 20.1954727 | -87.4780201 | 0.0 | no | yes |
| kan-tulum | 20.1938743 | -87.4656753 | unknown (no field in seed) | 20.1938743 | -87.4656753 | 0.0 | no | yes |
| karanda-tulum | 20.1924751 | -87.4730203 | unknown (no field in seed) | 20.1924751 | -87.4730203 | 0.0 | no | yes |
| kataleya | 20.1997998 | -87.4547070 | unknown (no field in seed) | 20.1997998 | -87.4547070 | 0.0 | no | yes |
| kateen | 20.1808443 | -87.4696312 | unknown (no field in seed) | 20.1808443 | -87.4696312 | 0.0 | no | yes |
| kauil | 20.1877788 | -87.4731659 | unknown (no field in seed) | 20.1877788 | -87.4731659 | 0.0 | no | yes |
| kiin-tulum | 20.2005615 | -87.4727860 | unknown (no field in seed) | 20.2005615 | -87.4727860 | 0.0 | no | yes |
| kikai | 20.1950991 | -87.4740965 | unknown (no field in seed) | 20.1950991 | -87.4740965 | 0.0 | no | yes |
| kim-koba | 20.2211049 | -87.4724147 | unknown (no field in seed) | 20.2211049 | -87.4724147 | 0.0 | no | yes |
| kinkax | 20.1950081 | -87.5136619 | unknown (no field in seed) | 20.1950081 | -87.5136619 | 0.0 | no | NO |
| kokoon-bohemio | 20.1746853 | -87.4617882 | unknown (no field in seed) | 20.1746853 | -87.4617882 | 0.0 | no | yes |
| kukul | 20.1910714 | -87.4641931 | unknown (no field in seed) | 20.1910714 | -87.4641931 | 0.0 | no | yes |
| kusam | 20.2199097 | -87.4646488 | unknown (no field in seed) | 20.2199097 | -87.4646488 | 0.0 | no | yes |
| lik-xelba | 20.1786340 | -87.4721675 | unknown (no field in seed) | 20.1786340 | -87.4721675 | 0.0 | no | yes |
| limas-tulum | 20.2000381 | -87.4921045 | unknown (no field in seed) | 20.2000381 | -87.4921045 | 0.0 | no | yes |
| love-kamilha | 20.1966487 | -87.4778707 | unknown (no field in seed) | 20.1966487 | -87.4778707 | 0.0 | no | yes |
| magnolia | 20.1929216 | -87.4779226 | unknown (no field in seed) | 20.1929216 | -87.4779226 | 0.0 | no | yes |
| maha-art | 20.2010567 | -87.4717688 | unknown (no field in seed) | 20.2010567 | -87.4717688 | 0.0 | no | yes |
| mane-luxury-residential | 20.1952029 | -87.4813542 | unknown (no field in seed) | 20.1952029 | -87.4813542 | 0.0 | no | yes |
| manik | 20.1811812 | -87.4650982 | unknown (no field in seed) | 20.1811812 | -87.4650982 | 0.0 | no | yes |
| mar-y-miel | 20.2002629 | -87.4526963 | unknown (no field in seed) | 20.2002629 | -87.4526963 | 0.0 | no | yes |
| mareah | 20.1954150 | -87.4644090 | unknown (no field in seed) | 20.1954150 | -87.4644090 | 0.0 | no | yes |
| mayan-view | 20.2124289 | -87.4409560 | unknown (no field in seed) | 20.2124289 | -87.4409560 | 0.0 | no | yes |
| meek | — | — | — | — | — | — | — | — |
| mistiq-villas | 20.1828572 | -87.4738963 | unknown (no field in seed) | 20.1828572 | -87.4738963 | 0.0 | no | yes |
| mizu-by-areia | 20.1852629 | -87.4740960 | unknown (no field in seed) | 20.1852629 | -87.4740960 | 0.0 | no | yes |
| mocca-by-pura-selva | 20.1908869 | -87.4730353 | unknown (no field in seed) | 20.1908869 | -87.4730353 | 0.0 | no | yes |
| mona-vie | — | — | — | — | — | — | — | — |
| muunek | 20.2051912 | -87.4697912 | unknown (no field in seed) | 20.2051912 | -87.4697912 | 0.0 | no | yes |
| muwan | 20.1937468 | -87.4601411 | unknown (no field in seed) | 20.1937468 | -87.4601411 | 0.0 | no | yes |
| naia-naay | 20.1934296 | -87.4675708 | unknown (no field in seed) | 20.1934296 | -87.4675708 | 0.0 | no | yes |
| naia-tulum | 20.1874104 | -87.4646071 | unknown (no field in seed) | 20.1874104 | -87.4646071 | 0.0 | no | yes |
| namas-tulum | — | — | — | — | — | — | — | — |
| narai-tulum | 20.2001088 | -87.4651167 | unknown (no field in seed) | 20.2001088 | -87.4651167 | 0.0 | no | yes |
| natal | 20.1921122 | -87.4662843 | unknown (no field in seed) | 20.1921122 | -87.4662843 | 0.0 | no | yes |
| nativa-tulum | 20.2140279 | -87.4815851 | unknown (no field in seed) | 20.2140279 | -87.4815851 | 0.0 | no | yes |
| nayal | — | — | — | — | — | — | — | — |
| neo-plus-by-areia | — | — | — | — | — | — | — | — |
| oniric-tulum | 20.1767689 | -87.4613391 | unknown (no field in seed) | 20.1767689 | -87.4613391 | 0.0 | no | yes |
| oriana | 20.1954873 | -87.4756044 | unknown (no field in seed) | 20.1954873 | -87.4756044 | 0.0 | no | yes |
| palma-y-arco | 20.1914293 | -87.4679523 | unknown (no field in seed) | 20.1914293 | -87.4679523 | 0.0 | no | yes |
| park-101 | 20.1956670 | -87.4512489 | unknown (no field in seed) | 20.1956670 | -87.4512489 | 0.0 | no | yes |
| peregrina | 20.2252113 | -87.4436350 | unknown (no field in seed) | 20.2252113 | -87.4436350 | 0.0 | no | yes |
| poc-ta-poc | 20.2090058 | -87.4770267 | unknown (no field in seed) | 20.2090058 | -87.4770267 | 0.0 | no | yes |
| regina-tulum | — | — | — | — | — | — | — | — |
| sagrad-ha | 20.2257940 | -87.4431539 | unknown (no field in seed) | 20.2257940 | -87.4431539 | 0.0 | no | yes |
| sands-tulum | 20.1943304 | -87.4748780 | unknown (no field in seed) | 20.1943304 | -87.4748780 | 0.0 | no | yes |
| santos | 20.2043831 | -87.4563753 | unknown (no field in seed) | 20.2043831 | -87.4563753 | 0.0 | no | yes |
| shanti-villas | — | — | — | — | — | — | — | — |
| siwa-elev | — | — | — | — | — | — | — | — |
| sunrise-residences | 20.1997223 | -87.4619768 | unknown (no field in seed) | 20.1997223 | -87.4619768 | 0.0 | no | yes |
| talulah | 20.1939597 | -87.4620026 | unknown (no field in seed) | 20.1939597 | -87.4620026 | 0.0 | no | yes |
| the-curve | 20.1987242 | -87.4607556 | unknown (no field in seed) | 20.1987242 | -87.4607556 | 0.0 | no | yes |
| tson | 20.1995897 | -87.4714370 | unknown (no field in seed) | 20.1995897 | -87.4714370 | 0.0 | no | yes |
| tsool | 20.1864207 | -87.4660690 | unknown (no field in seed) | 20.1864207 | -87.4660690 | 0.0 | no | yes |
| tuk-hacienda | 20.2127816 | -87.4486913 | unknown (no field in seed) | 20.2127816 | -87.4486913 | 0.0 | no | yes |
| twolum | — | — | — | — | — | — | — | — |
| tzunun | — | — | — | — | — | — | — | — |
| uh-balam | 20.1824375 | -87.4654375 | unknown (no field in seed) | 20.1824375 | -87.4654375 | 0.0 | no | yes |
| urbano | 20.2001861 | -87.4629512 | unknown (no field in seed) | 20.2001861 | -87.4629512 | 0.0 | no | yes |
| uxmal | 20.2091325 | -87.4774136 | unknown (no field in seed) | 20.2091325 | -87.4774136 | 0.0 | no | yes |
| uxul | 20.2027568 | -87.4518125 | unknown (no field in seed) | 20.2027568 | -87.4518125 | 0.0 | no | yes |
| vernal | 20.2142236 | -87.4401686 | unknown (no field in seed) | 20.2142236 | -87.4401686 | 0.0 | no | yes |
| villa-samana | — | — | — | — | — | — | — | — |
| vista-kuxtal | 20.1966123 | -87.4795789 | unknown (no field in seed) | 20.1966123 | -87.4795789 | 0.0 | no | yes |
| wamai | 20.1978973 | -87.4780792 | unknown (no field in seed) | 20.1978973 | -87.4780792 | 0.0 | no | yes |
| waye | 20.2046870 | -87.4523663 | unknown (no field in seed) | 20.2046870 | -87.4523663 | 0.0 | no | yes |
| xacte | 20.1924266 | -87.4777353 | unknown (no field in seed) | 20.1924266 | -87.4777353 | 0.0 | no | yes |
| xandria | — | — | — | — | — | — | — | — |
| xexen-xakah | 20.2010820 | -87.4779631 | unknown (no field in seed) | 20.2010820 | -87.4779631 | 0.0 | no | yes |
| xiimbal | 20.2005225 | -87.4675465 | unknown (no field in seed) | 20.2005225 | -87.4675465 | 0.0 | no | yes |
| xkaa-tulum | 20.2146632 | -87.4638996 | unknown (no field in seed) | 20.2146632 | -87.4638996 | 0.0 | no | yes |
| yuum-lum | 20.1891145 | -87.4651646 | unknown (no field in seed) | 20.1891145 | -87.4651646 | 0.0 | no | yes |

## Summary

- Tulum listings in the seed: **145** (131 with coordinates, 14 without — no pin, no guess).
- Pins drawn in the sea: **0** now, **0** with the frame's z-south conversion.
- Round-trip error: mean **0.0 m**, max **0.0 m**, over 1 km **0**.
- Outside the modelled region: **2** now (source coordinates outside x/z region: 2).
