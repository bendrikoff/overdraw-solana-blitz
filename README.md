# Overdraw

Overdraw is a head-to-head card game on Solana Devnet. Build a hand closer to 21 than your opponent’s without going bust. The first player to reach three points wins the duel and the escrowed stakes. [Play Overdraw](https://halwa-games.lol/)

## Play a duel

Two players each need a Solana wallet with Devnet SOL. One player chooses **Create a room**, sets a stake and shares the room code. The other chooses **Join a room**. Both players approve the stake and shared deal in their wallets. In **Collection**, players can open card packs and equip designs saved to their wallet.

## Verify a deal

Overdraw requests randomness from MagicBlock VRF for each shuffle and pack opening. The links below follow one round from its request to the oracle callback. [VRF request](https://explorer.solana.com/tx/5MDAUpNrw1dZpJZSH4pLvkaLmugaPav6jUARmPYp3PTU33bz8U6LLQapecKE9EoqdAKrWj42bxvGmTUgHwCx1Bpo?cluster=devnet) · [Oracle callback](https://explorer.solana.com/tx/4eJSJzR9fAgMGENM4StYiZytBJtutKzonuzRmBRtS7Dok5Zt2bAsvJHtWWX7BEtMMQ5duW1JT5fN9MWVbRbiZwCh?cluster=devnet)

The Rust programs implement the VRF request and callback, and the two-player stake escrow. [VRF source](chain/programs/overdraw-vrf/src/lib.rs) · [Escrow source](chain/programs/overdraw-wager/src/lib.rs)

## Run locally

Use Node.js 22.16 or later. From the repository root, run the following commands and open [localhost on port 3000](http://localhost:3000/).

```sh
npm ci
npm test
npm start
```

To verify the Devnet receipt above, run the following command from the repository root.

```sh
npm run proof:devnet -- BKws76gMaANyKcvoARJSCCdThsonQGDz6osbjzmuGMmL
```

A local server creates its own referee wallet for escrow settlement. To play staked duels on that server, fund the public referee address returned by `/api/matches/wager-config` with Devnet SOL.

## Руководство на русском

Карточная дуэль между двумя игроками с коллекционными картами. Дуэли используют MagicBlock VRF в Solana Devnet. Игроки по очереди подписывают общую раздачу своим кошельком. Открытие Devnet-пака также требует подписи. Правила дуэли доступны по кнопке «Правила».

## Запуск

Установите зависимости с помощью `npm install`, запустите `npm start` в этой папке и откройте http://localhost:3000. Нужен Node.js 22.16 или новее. Для публичного демо поднимите этот Node-сервер за HTTPS, передав `HOST=0.0.0.0` и порт платформы в `PORT`. Сервер обслуживает и интерфейс, и API проверяемой раздачи.

## Демонстрация для Solana Blitz v10

1. Разверните программу Overdraw в Solana Devnet. Скрипт сборки сохраняет публичный адрес после успешного деплоя. Если программа уже развёрнута, передайте серверу её адрес в `OVERDRAW_PROGRAM_ID`. Сервер читает настройки при запросе. [Сборка и публикация программы](chain/README.md)
2. Откройте **Collection → Packs**. На обеих карточках указана цена в Devnet SOL. Classic стоит 0,01 SOL, Atelier стоит 0,025 SOL и гарантирует хотя бы одну редкую карту. Нажмите **Buy & open** и подтвердите стоимость пака в кошельке. Перед подтверждением игра показывает ориентировочный итог с учётом создания аккаунта открытия и комиссий MagicBlock и Solana. После ответа оракула три карты появятся в коллекции. Кнопка **Resume opening** продолжает уже начатое открытие.
3. Подключите кошелёк через **Connect wallet**. В **Create room** выберите ставку в Devnet SOL и подтвердите создание комнаты в кошельке. Передайте второму игроку код или ссылку **Copy invite link**. В **Join room** игрок может выбрать комнату из списка или ввести её код, проверить ставку и подписать вход своим кошельком. Оставьте комнату открытой до входа второго игрока. Оба кошелька подписывают одну транзакцию, которая переводит две ставки в эскроу. После подтверждения участники подписывают раздачи. В следующем раунде первым ходит и подписывает другой игрок. После раунда можно скачать публичный протокол, доступный семь дней.
4. Для независимой проверки выполните `npm run proof:devnet -- <PDA_открытия>`. Для завершённой раздачи добавьте путь к сохранённому протоколу вторым аргументом. Проверяющему нужен публичный адрес программы и доступ к Devnet. Для заявки используйте выведенную ссылку на подтверждённую транзакцию. [Форма Solana Blitz](https://build.magicblock.app/?stage=blitz#submit)

| Параметр сервера | Назначение |
| --- | --- |
| `OVERDRAW_PROGRAM_ID` | Адрес собственной развёрнутой программы. По умолчанию читается из `chain/deployment.devnet.json`. |
| `OVERDRAW_RPC_URL` | Devnet RPC для сервера и команд проверки. По умолчанию используется публичный RPC Solana. |
| `OVERDRAW_PUBLIC_RPC_URL` | Отдельный URL Devnet RPC для браузера. Используйте публичный адрес или разрешённый для вашего сайта ключ. |
| `OVERDRAW_ROUNDS_DIR` | Каталог вне папки сайта для данных раздачи. Для хостинга используйте постоянный том. Комнаты, матчи и их протоколы хранятся в SQLite. |

В **Collection → Connect wallet** подпишите сообщение одним и тем же Solana-кошельком на каждом устройстве. Сервер хранит карты, подтверждённые открытия и выбранные оформления в файле `collections.sqlite` постоянного тома рядом с базой дуэлей. Новые паки покупаются в Solana Devnet. Уже записанные в SQLite карты доступны с любого устройства. Старые открытия с квитанцией Devnet можно восстановить по адресу открытия. Неподтверждённые карты, оставшиеся только в старом браузере, сохраняются в его локальном архиве.

Подтверждённый пак можно восстановить в другом браузере по адресу открытия с тем же кошельком. Выпуск экземпляра в виде Metaplex Core NFT — отдельная операция через инструмент проекта. [NFT и экспорт узоров](nft/README.md)

## Управление

Выберите карту мышью или стрелками. 1 — сыграть, 2 — обменять, 3 — остановиться. Дуэль идёт до 3 очков. У каждого игрока 2 обмена на всю дуэль. Звук включается кнопкой.

## Проверка

`npm test` проверяет правила, расчёт игровых очков, коллекцию, двоичный формат VRF, повторы отправки, серверную раздачу и проверку протокола. Проверка с участием живого оракула использует собственную развёрнутую программу и транзакцию Devnet.

## Выбор перед матчем

Создатель комнаты задаёт ставку в тестовых SOL с точностью до одного лампорта. Перед матчем каждый игрок выбирает одну способность. Способность остаётся на весь матч и восстанавливается в каждом раунде. Соперник выбирает свою способность при входе в комнату.

Third Eye раскрывает руку соперника, High Stake удваивает очки раунда для обоих, Rewind убирает последнюю карту своего стола, Seal запрещает сопернику обмены. Эффекты — локальная адаптация, а не подтверждённые правила Dolero.

## Ставки и выплаты в Solana Devnet

В каждой новой дуэли оба игрока подписывают одну транзакцию с одинаковой ставкой. Игра начинает раздачу после финального подтверждения эскроу. Первый игрок оплачивает комиссию за общую транзакцию и вносит возвращаемый резерв за хранение аккаунта. Победитель получает две ставки, резерв возвращается первому игроку. Раундовые очки определяют победителя дуэли до трёх.

Сервер подтверждает результат отдельным ключом арбитра. Программа эскроу выплачивает SOL одному из двух записанных кошельков либо возвращает обе ставки. Выход до первой раздачи возвращает ставки. После начала игры выход или пятиминутный пропуск хода отдаёт банк сопернику. При отключении обоих игроков ставки возвращаются. Через два часа после закрытия окна подписания каждый участник может инициировать возврат через **Last SOL escrow**. В квитанции есть ссылки на транзакции. [Программа эскроу в Devnet](https://explorer.solana.com/address/m9WUEWeBWMevsVy9v5NCB1bx9vGLaNB6BrVzR8iMD82?cluster=devnet)

Подписанные операции и решения о выплатах хранятся в `multiplayer.sqlite`. Сервер сохраняет транзакцию перед отправкой и возобновляет обработку после перезапуска. Файл `coin-referee.json` создаётся в `OVERDRAW_ROUNDS_DIR` с правами 0600. Сохраняйте его в защищённой резервной копии постоянного тома. Публичный адрес для пополнения запаса тестовых SOL на комиссии доступен в `/api/matches/wager-config`.

В **Leaderboard** вкладка **Most wins** считает победы, а **Most SOL won** суммирует ставки соперников после подтверждённых выплат. Возвращённые ставки и результаты старых очковых матчей не прибавляют SOL. Старые подтверждённые победы остаются в счётчике побед.
