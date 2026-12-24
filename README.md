# Hot Corner App Blocker

GNOME Shell extension that turns hot corners off while certain apps are focused, so that you don't leave a game by moving the pointer into a corner.

It works with GNOME's own hot corner and with [Custom Hot Corners - Extended](https://github.com/G-dH/custom-hot-corners-extended) (CHC-E).

The preferences have two lists:

- **Blocked apps**: hot corners are off while one of these is focused. An entry is compared with the app's name and desktop ID and with the window's title and WM class.
- **Allowed actions**: CHC-E actions that keep working anyway, such as `volume-up`. To keep GNOME's own hot corner working, allow `toggle-overview`.

In both lists case doesn't matter, `*` stands for any text and `?` for one character.

## Install

Needs GNOME 50 or 51 and `make`.

```sh
git clone https://github.com/Pbg4444/hotcorner-app-blocker.git
cd hotcorner-app-blocker
make install
```

Log out and back in, then enable it:

```sh
gnome-extensions enable hotcorner-app-blocker@pbg4444
```
