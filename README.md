<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="assets/brand/trimtab-logo-on-light.svg">
    <img src="assets/brand/trimtab-logo.svg" alt="Trimtab" width="280">
  </picture>
</p>

<p align="center"><b>A media buyer that checks your ads every day. And explains every move.</b><br>Trimtab watches your Meta and Google ad campaigns, moves budget toward what's working, pauses tired ads and cuts waste, inside spend caps you set. Changes that add spend always wait for your yes, and every change can be undone. You host it.</p>

<p align="center">
  <a href="https://amancollective.github.io/trimtab/app/"><b>Try the demo</b></a> ·
  <a href="#install-it">Install it</a> ·
  <a href="#the-rules">The rules</a> ·
  <a href="#connect-your-ad-accounts">Connect your ad accounts</a>
</p>

![Trimtab's Today page: a change waiting for approval, to raise the Retargeting budget from $90 to $113, and today's note for a Meta account: $42 a day moved from Winter sale to Lookalike 2%, a tired ad paused, and a wasteful ad set halved.](docs/example.png)

## What it does

When you only look at your ads on Sunday night, you pay for six days of drift: creative wears out, costs creep up, one ad set quietly eats the budget. Trimtab looks every morning, at the hour you choose:

1. **Reads each account**: every ad set (or campaign, where the campaign holds the budget), its daily budget, and the last 7 days of spend and results; and every ad, with how often people have seen it and how its clicks compare with the weeks before.
2. **Works out the day's changes** with [plain rules](#the-rules), each with a reason you can read.
3. **Makes the small ones** inside your limits, if you let it, and **asks you about the rest**. Anything that adds spend always asks.
4. **Writes a short note**: what it changed, what waits for you, and what was fine. It can post the note to Slack.

**It spends your money, so it's careful.** It never takes your daily budgets past the cap you set. Before it changes anything, it reads the budget again, and if someone changed it in Ads Manager since the check, it leaves it alone. If one half of a budget move fails, it puts the other half back. Suggestions you don't answer go out of date after a day, so you never approve yesterday's numbers. New accounts start with every change waiting for you; letting it make small changes by itself is your choice.

**What it doesn't do.** Trimtab moves budgets and pauses ads. It doesn't make ads, change audiences, bids or targeting, or start new campaigns, and it doesn't pause Google ads (only Meta ads); on Google it changes campaign budgets, and leaves shared budgets alone. Its rules are simple and written down here, not a prediction model: it does what a careful person would do each morning, and it can be wrong when a week's numbers are unusual. Awareness and video campaigns aren't judged on purchases.

**Tested how.** The rules, approvals, undo and the cap are tested in [test/](test/) against pretend Meta and Google Ads APIs ([src/sim.js](src/sim.js)) that answer and take changes the way their documentation describes. **It hasn't been run against real ad accounts yet.** Start with one account, with every change waiting for you, and please [open an issue](https://github.com/amancollective/trimtab/issues) with what you find.

[Try the demo](https://amancollective.github.io/trimtab/app/). It runs the real code in your browser, against a made-up coffee brand's Meta and Google accounts. Approve or decline what's waiting, undo a change in the change log, lower the cap and check again.

## The rules

Each morning, for each account, Trimtab looks at the last 7 days. It only judges something once it has spent twice your target or had 3 results.

| Rule | What it does | Waits for you? |
| --- | --- | --- |
| **Move budget** | From the ad set wasting most (cost per result over 125% of your target, or no results at all) to the cheapest one (under 85% of target) that spent its whole budget on 2 of the last 3 days. It moves 20% of the expensive one's budget, at most half the cheap one's. One move a day. | If it's bigger than your "ask me over" amount |
| **Raise a budget** | By 25%, for something under your target that spent its whole budget 3 days running, if the cap allows. | Always, because it adds spend |
| **Halve a budget** | For something that spent 3 times your target with no results. | If the cut is bigger than your "ask me over" amount |
| **Pause a tired ad** | Seen 4 or more times per person on average, with clicks down 30% or more from its earlier weeks. It always keeps one ad running in each ad set, and says when you need fresh creative. | Unless you allow it |
| **Stay under the cap** | If your budgets already add up to more than the cap, it says so and adds nothing. | Nothing to approve |

In **Ask me before every change** mode, everything waits for you. In **Make small changes by itself** mode, changes up to your "ask me over" amount happen by themselves, and the rest wait. **Stop changes by itself** turns that off for an account at once. Every change, waiting or made, is in the change log with its reason, and anything Trimtab made can be undone.

## Install it

You need [Node.js](https://nodejs.org) 22 or newer. Trimtab has no other dependencies.

**To try it on your own computer:**

```bash
git clone https://github.com/amancollective/trimtab.git
cd trimtab
npm start
```

Open [http://localhost:8080](http://localhost:8080). Without a password, the dashboard only answers on that computer.

**On Render:** fork this repository, then in [Render](https://render.com) choose **New**, then **Blueprint**, and pick your fork. Set `TRIMTAB_PUBLIC_URL` to the address Render gives you (or your own domain). Your accounts and change log are kept on a disk, which needs one of Render's paid plans. Sign in with the `TRIMTAB_PASSWORD` that Render made for you, under **Environment**.

**With Docker:**

```bash
docker build -t trimtab .
docker run -d -p 8080:8080 -v trimtab-data:/data \
  -e TRIMTAB_PASSWORD='choose-a-long-password' \
  -e TRIMTAB_PUBLIC_URL='https://ads.yourcompany.com' \
  trimtab
```

Put it on `https` behind your usual proxy (set `TRIMTAB_TRUST_PROXY=1` if the proxy is on another machine).

## Connect your ad accounts

**Meta ads.** In Meta Business Settings, make a system user, give it your ad accounts, and make a token for it with the `ads_read` and `ads_management` permissions. Paste it under **Connections**. Then add each ad account by its id, such as `act_1234567890`, with its currency. Trimtab counts purchases from the Meta pixel (or leads, if you choose leads), and uses Marketing API version v25.0.

**Google Ads.** In [Google Cloud](https://console.cloud.google.com), turn on the **Google Ads API** and make an OAuth client of the kind **Web application**, with `https://<your Trimtab>/auth/google/callback` as its redirect address. Paste its client id and secret under **Connections**, with a developer token from **API Center** in your Google Ads manager account, then press **Connect Google** and sign in with an account that can manage your ad accounts. A new developer token only works with test accounts until Google approves it for Basic access, which you apply for in API Center. Add each account by its customer id, such as 123-456-7890. Trimtab counts conversions, and uses Google Ads API version v26.

**The daily note (optional).** Paste a Slack incoming webhook under **Connections**, and the note is posted there each morning.

## Settings

| Setting | What it does |
| --- | --- |
| `TRIMTAB_PASSWORD` | Your dashboard password. Needed on any server. Without it, the dashboard only answers on the computer Trimtab runs on. |
| `TRIMTAB_PUBLIC_URL` | The `https` address of Trimtab, for Google's sign-in and the link in the daily note. |
| `TRIMTAB_SECRET` | Optional. Encrypts tokens and signs sign-ins. Set a long random value; without it Trimtab makes one and keeps it in the data folder. |
| `TRIMTAB_DATA_DIR` | Where your accounts and change log are kept. Default `./data`. |
| `TRIMTAB_TRUST_PROXY` | Set to `1` behind a proxy such as Render's. |
| `PORT`, `HOST` | Where to listen. Default `127.0.0.1:8080`; use `HOST=0.0.0.0` on a server. |

**What's kept.** In the data folder, `trimtab.json` holds your accounts and rules, the latest numbers for each ad set, the change log, the daily notes, and your Meta and Google tokens and Slack webhook, encrypted. Keep the folder private.

## Making changes

```bash
npm test        # the rules, approvals, undo and the cap, against pretend Meta and Google Ads
npm run build   # copy src/ into the demo after you change it
```

See [CONTRIBUTING.md](CONTRIBUTING.md). If you've run Trimtab against a real ad account, an issue saying what worked is very welcome.

## Want help?

Trimtab is made by **Aman Dudeja**. If you'd like it set up on your ad accounts, or rules that fit how you buy media, get in touch at **[amandudeja.com](https://amandudeja.com)**.

## Licence

Trimtab is released under the [GNU Affero General Public Licence, version 3](LICENSE). If you offer a changed version to others as a service, you must share your changes under the same licence.

The fonts are under the SIL Open Font Licence (see [site/fonts](site/fonts/README.md)). The demo's brand, campaigns and numbers are made up. Meta and Google Ads are trademarks of their owners; Trimtab isn't made by them or connected with them. The Trimtab name and logo identify this project; see [docs/brand.md](docs/brand.md) for how to use them.

## Contributing

Bug reports, ideas and fixes are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md).
