# Connecting your X32

The app uses two separate connections:

- **Control** goes over the network (Wi-Fi or Ethernet). It reads the desk and moves faders, EQ and effects.
- **Sound** goes over USB. It lets the app hear every channel separately, for the analyzer and the tuner.

Control works without sound. Without the USB cable you can still mix by chat; the app just can't listen.

## 1. Control: the network

1. Connect the desk's **REMOTE** port to your router or switch with an Ethernet cable. The other ports with the same shape (AES50 A, AES50 B and Ultranet) are for stage boxes and monitor mixers, so don't use those.
2. On the X32, press **SETUP** and open the **Network** tab. Write down the IP address, for example `192.168.1.50`.
3. Put the computer on the same network, by Wi-Fi or cable. Its IP address should normally start with the same three numbers as the desk's.
4. Run `npm start`, open <http://localhost:8032>, click **Desk** and type the address.

To connect on its own every time, put the address in `.env`:

```
X32_HOST=192.168.1.50
```

**Cable straight from the Mac to the desk?** Nothing hands out addresses then, so set one by hand. In **System Settings > Network**, open the Ethernet entry, then **Details > TCP/IP**. Set **Configure IPv4** to **Manually** and use the desk's first three numbers with a different last number (desk `192.168.1.50`, Mac `192.168.1.60`). The subnet mask is `255.255.255.0`. Leave the router empty.

**Keep the internet on.** The chat needs it to reach Claude, unless you use [local mode](chat-modes.md#local-a-model-on-your-own-computer). A Mac can use Wi-Fi for the internet and Ethernet for the desk at the same time.

## 2. Sound: the USB cable

1. Connect the USB port on the card at the back of the X32 to the computer. That port is the square USB-B kind, like a printer's.
2. **Go straight into the computer, without a hub.** 32 channels are a lot for a hub. On a Mac with only USB-C ports, use a USB-C to USB-B cable.
3. On a Mac, open **Audio MIDI Setup** to check. The desk should be in the list, usually as X-USB with 32 inputs.
4. In the app, go to **Listen & tune**, pick the desk under **Audio from** and press **Start listening**. Allow the microphone when the browser asks: that is how browsers name any audio input.

By default the X32 sends each channel's **raw input** to USB, before EQ and compression. That is right for checking tuning. To hear the effect of EQ changes too, change the card's output to a post-EQ point in the desk's **Routing** menu yourself. The app never touches routing.

## If something doesn't work

| Problem | Try this |
|---|---|
| "No reply from" the desk | Check that the desk is on, the cable is in **REMOTE**, and the computer is on the same network. Behringer's free X32-Edit app connects the same way, so it's a good test |
| The internet stops when Ethernet is in | In **System Settings > Network**, click **⋯**, choose **Set Service Order** and drag Wi-Fi above Ethernet |
| The desk isn't under **Audio from** | Connect the USB cable without a hub, then press **Look again** |
| Only 2 channels show up | Some browsers only offer the first 2. Use Chrome or Edge, or route the channels you need to USB 1 and 2 on the desk |
| Listening doesn't work from a phone | Browsers only allow audio input on `localhost` or `https`. Listen on the computer; the mixer and chat still work on the phone |
| The chat isn't signed in | Run `claude` in a terminal, type `/login`, then send the message again |
