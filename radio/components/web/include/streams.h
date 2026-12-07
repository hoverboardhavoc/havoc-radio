// The open event streams (GET /api/events): at most three sockets, oldest first, each with the events it has not been
// sent yet. Pure: compiled into the firmware and the host tests; web.cpp keeps the one table and touches it only in the
// web server task.
#pragma once
#include <cstddef>
#include <cstdint>

namespace web {

class Streams {
public:
    static constexpr int kMax = 3;
    // A stream that cannot take this many pushes in a row (2 s at two a second) is closed.
    static constexpr int kMaxSkips = 4;
    // The events: the state every push, the guide and the scan when they change. One bit each.
    static constexpr uint8_t kState = 1, kGuide = 2, kScan = 4;
    static constexpr int kEvents = 3;
    static constexpr uint8_t kAll = kState | kGuide | kScan;
    // budget: the bytes a stream is sent in one push at most, chunk framing included. The firmware gives lwIP's
    // TCP_SND_BUF, so a push fits a stream's send buffer and a send never waits for an acknowledgement.
    explicit Streams(size_t budget) : budget_(budget) {}
    size_t budget() const { return budget_; }

    // The network side of a push.
    class Out {
    public:
        // True when fd can take events now: all its earlier data is acknowledged.
        virtual bool writable(int fd) = 0;
        // Builds one event (a single bit) and gives its size on the wire.
        virtual size_t build(uint8_t event) = 0;
        // Sends the event built last to fd; false when the send fails.
        virtual bool send(int fd) = 0;
        virtual void close(int fd) = 0;
        // The free heap in bytes, read before each send.
        virtual uint32_t freeHeap() = 0;

    protected:
        ~Out() = default;
    };

    // Registers fd as the newest stream, with every event pending; false with every slot taken, when the caller
    // refuses the stream.
    bool add(int fd);
    bool full() const { return n_ == kMax; }
    // Forgets fd; false when it is not a stream. The server's close callback calls it for every socket it closes.
    bool remove(int fd);
    // Makes events pending on every stream, until each is sent to it.
    void mark(uint8_t events);
    // One push. A writable stream is sent its pending events that fit the budget together; one that does not fit stays
    // pending for a later push. The first event a stream takes in a push goes whatever its size. An event that
    // heap::skip holds back for the free heap stays pending too, without counting as a skip. The events go in turn,
    // starting one further each push, so none waits for more than kEvents pushes. Each event is built once, when the
    // first stream takes it. A stream whose send fails, or that is not writable kMaxSkips pushes in a row, is
    // forgotten before close is called for it, so no later push reaches it. A writable stream's skip count restarts.
    void push(Out& out);
    int count() const { return n_; }
    int fd(int i) const { return fd_[i]; }
    int skips(int i) const { return skips_[i]; }
    uint8_t pending(int i) const { return pending_[i]; }

private:
    size_t budget_;
    int fd_[kMax] = {};
    int skips_[kMax] = {};
    uint8_t pending_[kMax] = {};
    int n_ = 0;
    int turn_ = 0;  // the event that goes first in the next push
};

}  // namespace web
