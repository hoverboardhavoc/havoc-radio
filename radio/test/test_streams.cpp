// The event stream table: registering, refusing a fourth stream, skipping, closing, and no sends to a closed stream;
// the events pending per stream (set on a change, cleared on a send, kept on a skip, all of them on open), and a push
// that keeps each stream within its send buffer, taking the events in turn.
#include <string>
#include <vector>

#include "heap_wait.h"
#include "streams.h"
#include "test.h"

namespace {

using web::Streams;

// The firmware's send buffer, lwIP's TCP_SND_BUF (radio/sdkconfig.defaults).
constexpr size_t kBudget = 1460;

// A fake network: the fds whose sends fail and those that cannot take an event now, the size of each event, and
// every build, send and close in order. A send is recorded as "<fd><event>", the events as s, g and c (scan).
struct Net : Streams::Out {
    std::vector<int> failing;
    std::vector<int> busy;
    size_t size[8] = {0, 300, 450, 0, 600};
    std::vector<std::string> sent;
    std::string built;
    std::vector<int> closed;
    Streams* table = nullptr;  // when set, close also forgets the fd, as the server's close callback does
    uint8_t last = 0;
    uint32_t heap = 20000;  // the free heap each send sees

    static char name(uint8_t e) { return e == Streams::kState ? 's' : e == Streams::kGuide ? 'g' : 'c'; }
    bool writable(int fd) override {
        for (int f : busy)
            if (f == fd) return false;
        return true;
    }
    size_t build(uint8_t e) override {
        last = e;
        built += name(e);
        return size[e];
    }
    bool send(int fd) override {
        sent.push_back(std::to_string(fd) + name(last));
        for (int f : failing)
            if (f == fd) return false;
        return true;
    }
    void close(int fd) override {
        closed.push_back(fd);
        if (table) CHECK(!table->remove(fd));
    }
    uint32_t freeHeap() override { return heap; }
    // The fds sent to, in order, whatever the event.
    std::vector<int> fds() const {
        std::vector<int> v;
        for (const auto& s : sent) v.push_back(std::stoi(s));
        return v;
    }
    std::string joined() const {
        std::string j;
        for (const auto& s : sent) j += (j.empty() ? "" : " ") + s;
        return j;
    }
};

// A table whose streams have only the state pending, as after their first push.
void settle(Streams& s) {
    Net n;
    for (int k = 0; k < Streams::kEvents; k++) s.push(n);
    for (int i = 0; i < s.count(); i++) CHECK_EQ(s.pending(i), 0);
}

}  // namespace

TEST(streams_register_up_to_three_and_refuse_a_fourth) {
    Streams s{kBudget};
    CHECK_EQ(s.count(), 0);
    CHECK(s.add(54));
    CHECK(s.add(55));
    CHECK(!s.full());
    CHECK(s.add(56));
    CHECK(s.full());
    CHECK(!s.add(57));  // no replacing: the open streams stay
    CHECK_EQ(s.count(), 3);
    CHECK_EQ(s.fd(0), 54);
    CHECK_EQ(s.fd(1), 55);
    CHECK_EQ(s.fd(2), 56);
}

TEST(streams_same_socket_twice_is_one_stream) {
    Streams s{kBudget};
    s.add(54);
    s.add(55);
    CHECK(s.add(54));
    CHECK_EQ(s.count(), 2);
    CHECK_EQ(s.fd(0), 55);
    CHECK_EQ(s.fd(1), 54);
}

TEST(streams_close_frees_the_slot) {
    Streams s{kBudget};
    s.add(54);
    s.add(55);
    s.add(56);
    CHECK(s.remove(54));
    CHECK(!s.remove(54));
    CHECK(!s.remove(60));  // a socket that never was a stream
    CHECK_EQ(s.count(), 2);
    CHECK_EQ(s.fd(0), 55);
    CHECK(s.add(57));  // the freed slot takes it
    CHECK_EQ(s.fd(2), 57);
}

TEST(streams_push_reaches_every_stream_oldest_first) {
    Streams s{kBudget};
    s.add(54);
    s.add(55);
    s.add(56);
    settle(s);
    Net n;
    s.mark(Streams::kState);
    s.push(n);
    CHECK(n.fds() == (std::vector<int>{54, 55, 56}));
    CHECK_STR(n.built, "s");  // built once for every stream
    CHECK(n.closed.empty());
}

TEST(streams_failed_send_closes_once_and_is_never_sent_to_again) {
    for (int bad : {54, 55}) {
        Streams s{kBudget};
        s.add(54);
        s.add(55);
        settle(s);
        Net n;
        n.table = &s;
        n.failing = {bad};
        s.mark(Streams::kState);
        s.push(n);
        CHECK(n.fds() == (std::vector<int>{54, 55}));  // the other stream still gets this event
        CHECK(n.closed == (std::vector<int>{bad}));
        CHECK_EQ(s.count(), 1);
        CHECK(s.fd(0) != bad);
        n.sent.clear();
        s.mark(Streams::kState);
        s.push(n);
        CHECK(n.fds() == (std::vector<int>{bad == 54 ? 55 : 54}));
        CHECK(n.closed == (std::vector<int>{bad}));
    }
}

TEST(streams_a_failed_send_ends_the_push_for_that_stream) {
    Streams s{kBudget};
    s.add(54);
    s.add(55);
    Net n;
    n.table = &s;
    n.failing = {54};
    s.push(n);  // both new: every event pending
    CHECK_STR(n.joined(), "54s 55s 55g 55c");
    CHECK(n.closed == (std::vector<int>{54}));
}

TEST(streams_all_sends_fail) {
    Streams s{kBudget};
    s.add(54);
    s.add(55);
    Net n;
    n.failing = {54, 55};
    s.mark(Streams::kState);
    s.push(n);
    CHECK(n.closed == (std::vector<int>{54, 55}));
    CHECK_EQ(s.count(), 0);
    n.sent.clear();
    s.push(n);
    CHECK(n.sent.empty());
}

TEST(streams_not_writable_skips_and_closes_at_the_fourth_skip_in_a_row) {
    Streams s{kBudget};
    s.add(54);
    s.add(55);
    Net n;
    n.table = &s;
    n.busy = {54};
    for (int k = 1; k < Streams::kMaxSkips; k++) {
        s.mark(Streams::kState);
        s.push(n);
        CHECK(n.closed.empty());
        CHECK_EQ(s.count(), 2);
        CHECK_EQ(s.skips(0), k);
        CHECK_EQ(s.skips(1), 0);
    }
    s.push(n);
    CHECK(n.closed == (std::vector<int>{54}));
    CHECK_EQ(s.count(), 1);
    CHECK_EQ(s.fd(0), 55);
    n.sent.clear();
    s.mark(Streams::kState);
    s.push(n);
    CHECK(n.fds() == (std::vector<int>{55}));
    CHECK(n.closed == (std::vector<int>{54}));
}

TEST(streams_a_sent_event_resets_the_skips) {
    Streams s{kBudget};
    s.add(54);
    Net n;
    for (int round = 0; round < 3; round++) {
        n.busy = {54};
        for (int k = 1; k < Streams::kMaxSkips; k++) s.push(n);
        CHECK_EQ(s.skips(0), Streams::kMaxSkips - 1);
        n.busy.clear();
        s.mark(Streams::kState);
        s.push(n);
        CHECK_EQ(s.skips(0), 0);
    }
    CHECK(n.closed.empty());
    CHECK_EQ(s.count(), 1);
}

TEST(streams_skips_follow_their_stream) {
    Streams s{kBudget};
    s.add(54);
    s.add(55);
    Net n;
    n.busy = {55};
    s.push(n);
    s.push(n);
    CHECK_EQ(s.skips(1), 2);
    CHECK_EQ(s.pending(1), Streams::kAll);
    CHECK(s.remove(54));  // 55 moves to the first slot with its count and its pending events
    CHECK_EQ(s.fd(0), 55);
    CHECK_EQ(s.skips(0), 2);
    CHECK_EQ(s.pending(0), Streams::kAll);
    CHECK(s.add(56));
    CHECK_EQ(s.skips(1), 0);  // a new stream starts with none
    s.push(n);
    s.push(n);
    CHECK(n.closed == (std::vector<int>{55}));
    CHECK_EQ(s.count(), 1);
    CHECK_EQ(s.fd(0), 56);
}

TEST(streams_every_event_is_sent_on_open) {
    Streams s{kBudget};
    s.add(54);
    settle(s);
    CHECK(s.add(55));
    CHECK_EQ(s.pending(1), Streams::kAll);
    Net n;
    s.mark(Streams::kState);
    s.push(n);
    CHECK_STR(n.joined(), "54s 55s 55g 55c");  // the guide and the scan only to the new stream
    CHECK_EQ(s.pending(0), 0);
    CHECK_EQ(s.pending(1), 0);
}

TEST(streams_a_change_is_pending_until_sent) {
    Streams s{kBudget};
    s.add(54);
    s.add(55);
    settle(s);
    Net n;
    // A guide change: pending on both streams; 55 is not writable and keeps it.
    s.mark(Streams::kState | Streams::kGuide);
    CHECK_EQ(s.pending(0), Streams::kState | Streams::kGuide);
    CHECK_EQ(s.pending(1), Streams::kState | Streams::kGuide);
    n.busy = {55};
    s.push(n);
    CHECK_STR(n.joined(), "54s 54g");
    CHECK_EQ(s.pending(0), 0);
    CHECK_EQ(s.pending(1), Streams::kState | Streams::kGuide);
    // The next pushes without a change: 54 gets the state only; 55, writable again, gets the guide it missed.
    n.sent.clear();
    s.mark(Streams::kState);
    s.push(n);
    CHECK_STR(n.joined(), "54s");
    n.busy.clear();
    n.sent.clear();
    s.mark(Streams::kState);
    s.push(n);
    CHECK_STR(n.joined(), "54s 55s 55g");
    CHECK_EQ(s.pending(1), 0);
    // A scan change while both take events: sent once to each, then no more until the next change.
    n.sent.clear();
    s.mark(Streams::kState | Streams::kScan);
    s.push(n);
    CHECK_STR(n.joined(), "54s 55s 54c 55c");
    n.sent.clear();
    n.built.clear();
    s.mark(Streams::kState);
    s.push(n);
    CHECK_STR(n.joined(), "54s 55s");
    CHECK_STR(n.built, "s");  // nothing else built
}

TEST(streams_a_push_stays_within_the_send_buffer) {
    Streams s{kBudget};
    s.add(54);
    settle(s);
    Net n;
    // The state and a large scan event do not fit one push together: one goes each push, and neither waits more
    // than kEvents - 1 pushes.
    n.size[Streams::kState] = 750;
    n.size[Streams::kScan] = 1400;
    std::string order;
    for (int k = 0; k < 6; k++) {
        n.sent.clear();
        s.mark(Streams::kState | Streams::kScan);
        s.push(n);
        size_t bytes = 0;
        for (const auto& e : n.sent) bytes += n.size[e.back() == 's' ? Streams::kState : Streams::kScan];
        CHECK(bytes <= kBudget);
        CHECK_EQ(n.sent.size(), 1u);
        order += n.sent[0].back();
    }
    CHECK_STR(order, "sccscc");
    // Small events: all three in one push.
    n.size[Streams::kState] = 300;
    n.size[Streams::kScan] = 400;
    n.sent.clear();
    s.mark(Streams::kAll);
    s.push(n);
    CHECK_EQ(n.sent.size(), 3u);
    CHECK_EQ(s.pending(0), 0);
}

TEST(streams_an_event_left_out_stays_pending_for_the_stream_it_did_not_fit) {
    Streams s{kBudget};
    s.add(54);
    settle(s);
    s.add(55);  // new: every event pending
    Net n;
    n.size[Streams::kState] = 750;
    n.size[Streams::kGuide] = 1000;
    n.size[Streams::kScan] = 500;
    s.mark(Streams::kState);
    s.push(n);  // the turn starts at the state
    CHECK_STR(n.joined(), "54s 55s 55c");
    CHECK_EQ(s.pending(0), 0);
    CHECK_EQ(s.pending(1), Streams::kGuide);
    n.sent.clear();
    s.mark(Streams::kState);
    s.push(n);  // the guide's turn first
    CHECK_STR(n.joined(), "55g 54s");
    CHECK_EQ(s.pending(1), Streams::kState);
}

TEST(streams_an_event_over_the_budget_goes_alone_as_the_first_of_a_push) {
    Streams s{kBudget};
    s.add(54);
    settle(s);
    Net n;
    n.size[Streams::kState] = 1500;
    s.mark(Streams::kState | Streams::kScan);
    s.push(n);  // the state's turn
    CHECK_STR(n.joined(), "54s");
    CHECK_EQ(s.pending(0), Streams::kScan);
    n.sent.clear();
    s.mark(Streams::kState);
    s.push(n);  // the guide's turn, then the scan's
    CHECK_STR(n.joined(), "54c");
    CHECK_EQ(s.pending(0), Streams::kState);
}

TEST(streams_short_of_memory_an_event_over_512_bytes_stays_pending_without_a_skip) {
    Streams s{kBudget};
    s.add(54);
    s.add(55);
    settle(s);
    Net n;
    n.table = &s;
    n.size[Streams::kState] = 600;
    n.size[Streams::kScan] = 400;
    n.heap = web::heap::kLow - 1;
    // The state waits on both streams; the small scan event goes.
    for (int k = 0; k < 2 * Streams::kMaxSkips; k++) {
        n.sent.clear();
        s.mark(Streams::kState | Streams::kScan);
        s.push(n);
        CHECK_STR(n.joined(), "54c 55c");
        CHECK_EQ(s.pending(0), Streams::kState);
        CHECK_EQ(s.skips(0), 0);  // never closed for it
    }
    CHECK(n.closed.empty());
    CHECK_EQ(s.count(), 2);
    // Memory back: the state goes at the next push.
    n.heap = web::heap::kLow;
    n.sent.clear();
    s.mark(Streams::kState);
    s.push(n);
    CHECK_STR(n.joined(), "54s 55s");
    CHECK_EQ(s.pending(0), 0);
    CHECK_EQ(s.pending(1), 0);
}

TEST(heap_wait_only_for_sends_over_512_bytes_under_8_kb_for_2_s_then_close) {
    using namespace web::heap;
    CHECK(act(513, kLow - 1, 0) == Act::Wait);
    CHECK(act(512, kLow - 1, 0) == Act::Send);  // small sends never wait
    CHECK(act(512, 0, kMaxWaitMs) == Act::Send);  // nor close
    CHECK(act(513, kLow, 0) == Act::Send);      // 8 KB free is enough
    CHECK(act(513, kLow, kMaxWaitMs) == Act::Send);
    CHECK(act(40000, 0, kMaxWaitMs - kStepMs) == Act::Wait);
    CHECK(act(40000, 0, kMaxWaitMs) == Act::Close);  // after 2 s the connection is closed, nothing sent
    // Stepping as the sender does: 100 steps of 20 ms with the heap held low, then the close.
    uint32_t waited = 0;
    int steps = 0;
    Act a;
    for (; (a = act(1460, 3000, waited)) == Act::Wait; waited += kStepMs) steps++;
    CHECK_EQ(steps, 100);
    CHECK(a == Act::Close);
    // Memory back during the wait: the send goes.
    waited = 0;
    for (steps = 0; (a = act(1460, steps < 30 ? 3000 : kLow, waited)) == Act::Wait; waited += kStepMs) steps++;
    CHECK_EQ(steps, 30);
    CHECK(a == Act::Send);
    CHECK(skip(513, kLow - 1));
    CHECK(!skip(513, kLow));
    CHECK(!skip(512, 0));
}
