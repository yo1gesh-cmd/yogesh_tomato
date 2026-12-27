# Put Tomato on AWS

These steps are for someone who has never used AWS. You need about 30 minutes.

At the end, one server runs everything:

```
internet --> Caddy (HTTPS) --> Tomato app --> MongoDB
```

Only Caddy can be reached from the internet. MongoDB is closed to the outside.

**Cost:** about $22 a month for the server, its disk and its public address. A new AWS account gets free credits that can pay for this for up to 6 months. Do step 1 so you get a warning before you spend real money.

**Keys:** they go into a file called `.env` on the server. Never put them in GitHub or in a chat. The setup script makes this file for you.

## 1. Set a money warning

1. Sign in to the [AWS console](https://console.aws.amazon.com).
2. Search for **Budgets** at the top, open it, and press **Create budget**.
3. Choose **Use a template**, then **Zero spend budget**. Type your email and press **Create budget**.

## 2. Make the server

1. At the top right, choose the region **Asia Pacific (Mumbai)**.
2. Search for **EC2**, open it, and press **Launch instance**.
3. Fill in the page:

| Field | Choose |
|---|---|
| Name | `tomato` |
| Application and OS Images | **Ubuntu**, then **Ubuntu Server 24.04 LTS**, 64-bit (x86) |
| Instance type | **t3.small** |
| Key pair | **Proceed without a key pair** (you will connect in the browser) |
| Network settings | Tick **Allow SSH traffic from** Anywhere, **Allow HTTPS traffic** and **Allow HTTP traffic** |
| Configure storage | **20** GiB, gp3 |

4. Press **Launch instance**.

SSH is open to everyone here so that the browser connection works. Nobody can log in with a password, because Ubuntu servers on AWS only accept keys.

## 3. Give it an address that does not change

1. In the EC2 menu on the left, open **Elastic IPs** and press **Allocate Elastic IP address**, then **Allocate**.
2. Select the new address. Press **Actions**, then **Associate Elastic IP address**.
3. Choose your `tomato` instance and press **Associate**.
4. Copy the address, for example `13.200.10.20`.

## 4. Get a free web name

HTTPS needs a name, not only numbers. If you own a domain, point it to the address from step 3 and go to step 5.

1. Open [duckdns.org](https://www.duckdns.org) and sign in.
2. Type a name, for example `my-tomato`, and press **add domain**.
3. Put the address from step 3 into **current ip** and press **update ip**.

Your name is now `my-tomato.duckdns.org`.

## 5. Install Tomato

1. In EC2, open **Instances**, select `tomato`, and press **Connect**.
2. Stay on the **EC2 Instance Connect** tab and press **Connect**. A black window opens.
3. Paste these lines and press Enter:

```bash
git clone https://github.com/yo1gesh-cmd/yogesh_tomato.git
cd yogesh_tomato
sudo bash deploy/setup.sh
```

The script asks for three things:

- your web name from step 4
- an email for the admin login
- your Groq key (make one at [console.groq.com/keys](https://console.groq.com/keys)). You will not see it while you paste it. Press Enter to skip it for now.

It makes all other secrets by itself. The first run takes a few minutes.

## 6. Check it

Open `https://my-tomato.duckdns.org/health` with your own name. You should see `{"ok":true}`. The API docs are at `/docs`.

Then run the load test from the brief, in the same black window:

```bash
sudo docker run --rm -v "$PWD":/app -w /app node:22-slim \
  node scripts/simulate.js --url=https://my-tomato.duckdns.org --orders=300 --seconds=120
```

It should end with `PASS`.

## Later

Run these inside the `yogesh_tomato` folder on the server.

| I want to | Do this |
|---|---|
| Install new code | `git pull`, then `sudo bash deploy/setup.sh` |
| Change a key | `sudo nano .env`, then `sudo bash deploy/setup.sh` |
| See the admin password | `sudo grep ADMIN_PASSWORD .env` (change it before the first start; later it stays as it was) |
| Read the app's messages | `sudo docker logs --tail 100 tomato-api-1` |
| Close the test hooks | Set `EVAL_HOOKS=false` and `MOCK_PAYMENTS=false` in `.env`, then run the setup script |
| Stop paying | In EC2, **terminate** the instance, then **release** the Elastic IP. This deletes all data. |

A stopped server still costs a little, because its disk and its address stay yours.

## If something is wrong

- **The page does not open:** check that HTTP and HTTPS are both allowed in the instance's **Security** tab.
- **The browser says the connection is not safe:** wait two minutes. If it stays, check that DuckDNS shows the address from step 3, then run `sudo docker logs --tail 50 tomato-caddy-1`.
- **The setup stopped halfway:** run `sudo bash deploy/setup.sh` again. It continues safely.
