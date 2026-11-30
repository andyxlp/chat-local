#include <dirent.h>
#include <errno.h>
#include <poll.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

static const char *fixture_action;
static int notified;

static void pause_after_snapshot(void) {
    if (notified++) return;
    struct pollfd approval = { .fd = 3, .events = POLLIN };
    char release;
    if (write(3, "R", 1) != 1 || poll(&approval, 1, 2000) != 1 ||
        read(3, &release, 1) != 1 || release != 'C') _exit(70);
}

static ssize_t fixture_read(int fd, void *buffer, size_t size) {
    ssize_t count = read(fd, buffer, size);
    if (count > 0 && (!strcmp(fixture_action, "read") || !strcmp(fixture_action, "fingerprint"))) {
        pause_after_snapshot();
    }
    return count;
}

static int fixture_fstatat(int fd, const char *name, struct stat *entry, int flags) {
    int result = fstatat(fd, name, entry, flags);
    if (!result && !strcmp(fixture_action, "info")) pause_after_snapshot();
    return result;
}

static struct dirent *fixture_readdir(DIR *directory) {
    struct dirent *entry = readdir(directory);
    if (!entry && !errno && !strcmp(fixture_action, "list")) {
        pause_after_snapshot();
        errno = 0;
    }
    return entry;
}

#define read fixture_read
#define fstatat fixture_fstatat
#define readdir fixture_readdir
#define main workspace_main
#include "../../src/core/files/workspace-file.c"
#undef main

int main(int argc, char **argv) {
    if (argc != 9) return 70;
    fixture_action = argv[1];
    return workspace_main(argc, argv);
}
