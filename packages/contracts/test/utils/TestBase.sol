// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

/// @notice Minimal Foundry/EDR-compatible cheatcode interface for offline Solidity tests.
interface Vm {
    struct Log {
        bytes32[] topics;
        bytes data;
        address emitter;
    }

    function prank(address msgSender) external;
    function startPrank(address msgSender) external;
    function stopPrank() external;
    function warp(uint256 newTimestamp) external;
    function roll(uint256 newHeight) external;
    function expectRevert() external;
    function expectRevert(bytes4 revertData) external;
    function expectRevert(bytes calldata revertData) external;
    function expectEmit(bool checkTopic1, bool checkTopic2, bool checkTopic3, bool checkData) external;
    function expectEmit(bool checkTopic1, bool checkTopic2, bool checkTopic3, bool checkData, address emitter) external;
    function deal(address account, uint256 newBalance) external;
    function etch(address target, bytes calldata newRuntimeBytecode) external;
    function assume(bool condition) external pure;
    function addr(uint256 privateKey) external pure returns (address);
    function recordLogs() external;
    function getRecordedLogs() external returns (Log[] memory);
}

/// @notice Zero-external-dependency base contract for Hardhat 3 Solidity unit & fuzz tests.
abstract contract TestBase {
    Vm internal constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function assertTrue(bool condition) internal pure {
        if (!condition) revert("assertTrue failed");
    }

    function assertTrue(bool condition, string memory err) internal pure {
        if (!condition) revert(err);
    }

    function assertFalse(bool condition) internal pure {
        if (condition) revert("assertFalse failed");
    }

    function assertFalse(bool condition, string memory err) internal pure {
        if (condition) revert(err);
    }

    function assertEq(uint256 a, uint256 b) internal pure {
        if (a != b) revert(string.concat("assertEq(uint256): ", _toString(a), " != ", _toString(b)));
    }

    function assertEq(uint256 a, uint256 b, string memory err) internal pure {
        if (a != b) revert(string.concat(err, ": ", _toString(a), " != ", _toString(b)));
    }

    function assertEq(int256 a, int256 b) internal pure {
        if (a != b) revert("assertEq(int256) failed");
    }

    function assertEq(int256 a, int256 b, string memory err) internal pure {
        if (a != b) revert(err);
    }

    function assertEq(address a, address b) internal pure {
        if (a != b) revert(string.concat("assertEq(address): ", _toHexString(a), " != ", _toHexString(b)));
    }

    function assertEq(address a, address b, string memory err) internal pure {
        if (a != b) revert(string.concat(err, ": ", _toHexString(a), " != ", _toHexString(b)));
    }

    function assertEq(bool a, bool b) internal pure {
        if (a != b) revert("assertEq(bool) failed");
    }

    function assertEq(bool a, bool b, string memory err) internal pure {
        if (a != b) revert(err);
    }

    function assertEq(bytes32 a, bytes32 b) internal pure {
        if (a != b) revert("assertEq(bytes32) failed");
    }

    function assertEq(bytes32 a, bytes32 b, string memory err) internal pure {
        if (a != b) revert(err);
    }

    function assertEq(string memory a, string memory b) internal pure {
        if (keccak256(bytes(a)) != keccak256(bytes(b))) {
            revert(string.concat("assertEq(string): ", a, " != ", b));
        }
    }

    function assertEq(string memory a, string memory b, string memory err) internal pure {
        if (keccak256(bytes(a)) != keccak256(bytes(b))) {
            revert(string.concat(err, ": ", a, " != ", b));
        }
    }

    function assertEq(bytes memory a, bytes memory b) internal pure {
        if (keccak256(a) != keccak256(b)) revert("assertEq(bytes) failed");
    }

    function assertEq(bytes memory a, bytes memory b, string memory err) internal pure {
        if (keccak256(a) != keccak256(b)) revert(err);
    }

    function assertGe(uint256 a, uint256 b) internal pure {
        if (a < b) revert(string.concat("assertGe: ", _toString(a), " < ", _toString(b)));
    }

    function assertGe(uint256 a, uint256 b, string memory err) internal pure {
        if (a < b) revert(string.concat(err, ": ", _toString(a), " < ", _toString(b)));
    }

    function assertLe(uint256 a, uint256 b) internal pure {
        if (a > b) revert(string.concat("assertLe: ", _toString(a), " > ", _toString(b)));
    }

    function assertLe(uint256 a, uint256 b, string memory err) internal pure {
        if (a > b) revert(string.concat(err, ": ", _toString(a), " > ", _toString(b)));
    }

    function assertGt(uint256 a, uint256 b) internal pure {
        if (a <= b) revert(string.concat("assertGt: ", _toString(a), " <= ", _toString(b)));
    }

    function assertGt(uint256 a, uint256 b, string memory err) internal pure {
        if (a <= b) revert(string.concat(err, ": ", _toString(a), " <= ", _toString(b)));
    }

    function assertLt(uint256 a, uint256 b) internal pure {
        if (a >= b) revert(string.concat("assertLt: ", _toString(a), " >= ", _toString(b)));
    }

    function assertLt(uint256 a, uint256 b, string memory err) internal pure {
        if (a >= b) revert(string.concat(err, ": ", _toString(a), " >= ", _toString(b)));
    }

    function assertApproxEqAbs(uint256 a, uint256 b, uint256 maxDelta) internal pure {
        uint256 delta = a > b ? a - b : b - a;
        if (delta > maxDelta) {
            revert(string.concat("assertApproxEqAbs: delta ", _toString(delta), " > ", _toString(maxDelta)));
        }
    }

    function assertApproxEqAbs(uint256 a, uint256 b, uint256 maxDelta, string memory err) internal pure {
        uint256 delta = a > b ? a - b : b - a;
        if (delta > maxDelta) {
            revert(string.concat(err, ": delta ", _toString(delta), " > ", _toString(maxDelta)));
        }
    }

    function _toString(uint256 value) private pure returns (string memory) {
        if (value == 0) return "0";
        uint256 temp = value;
        uint256 digits;
        while (temp != 0) {
            digits++;
            temp /= 10;
        }
        bytes memory buffer = new bytes(digits);
        while (value != 0) {
            digits--;
            buffer[digits] = bytes1(uint8(48 + (value % 10)));
            value /= 10;
        }
        return string(buffer);
    }

    function _toHexString(address account) private pure returns (string memory) {
        bytes16 hexSymbols = "0123456789abcdef";
        uint256 value = uint256(uint160(account));
        bytes memory buffer = new bytes(42);
        buffer[0] = "0";
        buffer[1] = "x";
        for (uint256 i = 41; i > 1; --i) {
            buffer[i] = hexSymbols[value & 0xf];
            value >>= 4;
        }
        return string(buffer);
    }
}
