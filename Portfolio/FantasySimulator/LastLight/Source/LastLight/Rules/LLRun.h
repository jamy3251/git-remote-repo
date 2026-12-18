#pragma once
#include "CoreMinimal.h"
#include "Rules/LLStory.h"

enum class ELLResult : uint8 { None, Saved, Drove, Fooled, Hurt, Empty };

struct FLLReply { FString Text, Sound; bool bRepeat = false; };

struct FLLVoice
{
	bool bReal = false, bGone = false;
	bool bDoubtPending = false, bDoubtDone = false;
	TMap<FString, FLLReply> Said;   // 처음 한 대답
	int32 AskCount = 0;
};

/**
 * 사흘 밤의 규칙. 액터, 시간, 렌더링을 모른다.
 * 핵심: 빈것은 공개된 사실과 "어둠에 울려 퍼진 대답"만 안다.
 */
class LASTLIGHT_API FLLRun
{
public:
	FLLRun(const FLLStory& InStory, int32 InSeed);

	// 저녁
	int32 Night() const { return NightNo; }
	const FString& Target() const { return TargetId; }
	bool IsHome(const FString& Who) const { return Home.Contains(Who); }
	TArray<FString> AtTable() const;
	TArray<FLLLine> LinesFor(const FString& Who) const;
	void Serve(const FString& Who);
	void Hear(const FLLLine& Line);
	bool Knows(const FString& Fact) const { return Heard.Contains(Fact); }
	/** 길에서 던질 수 있는 부름. 들은 순서대로. */
	TArray<FString> Calls() const;
	TArray<FString> Sources(const FString& Fact) const { const TArray<FString>* S = Heard.Find(Fact); return S ? *S : TArray<FString>(); }

	// 밤
	void StartNight();
	FLLReply Ask(int32 Voice, const FString& Fact);
	bool WantsDoubt(int32 Voice) const;
	/** 상대가 묻는다. 참이면 받아들인 것. 빈것은 무엇이든 받아들인다. */
	bool AnswerDoubt(int32 Voice, const FString& Who);
	void BeginDoubt(int32 Voice) { Voices[Voice].bDoubtPending = true; Log(TEXT("doubt_asked"), TEXT("")); }
	ELLResult Hand(int32 Voice);
	void Repel(int32 Voice);
	/** 집에 돌아왔거나 쓰러져 밤이 끝났다. */
	ELLResult EndNight(bool bCollapsed = false);

	bool IsLeaked(const FString& Fact) const { return Leaked.Contains(Fact); }
	/** 어젯밤 가장 수상했던 대답을 식탁에서 되짚어 주는 말. 없으면 빈 줄. */
	FLLLine RecapLine() const;
	bool IsOver() const { return NightNo > 3; }
	void Log(const FString& Kind, const FString& Detail);

	const FLLStory& Story;
	TArray<FLLVoice> Voices;
	TArray<ELLResult> Results;
	FString FirstServed;
	TArray<FString> Journal;   // JSONL. 시험 뒤에 읽는다.
	double Clock = 0;          // 게임이 채워 주는 초
	int32 Seed = 0;

	static const TCHAR* Name(ELLResult R);

private:
	bool Check(const FString& Cond) const;
	FRandomStream Rng;
	int32 NightNo = 1;
	FString TargetId;
	TSet<FString> Home, Leaked;
	TMap<FString, TArray<FString>> Heard;
	TArray<FString> HeardOrder;
	ELLResult Tonight = ELLResult::None;
	FString FooledBy;
};
